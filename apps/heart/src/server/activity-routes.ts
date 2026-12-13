import {
  type ActivityPage,
  ActivityQuery,
  type ActivityRow,
  type ActivitySeverity,
  EventActor,
  EventKind,
  type Incident,
  type IncidentsView,
  type OperatorModeRow,
} from "@boros/shared";
import type { Hono } from "hono";
import { z } from "zod";
import type { Db } from "../db/database";

export interface ActivityRoutesDeps {
  db: () => Pick<Db, "all">;
  hasProject: (slug: string) => boolean;
  incidents: () => { open(): Incident[] };
  /** The operator's record per detector; none until the operator runs in shadow mode. */
  operatorModes?: (project: string) => OperatorModeRow[];
}

const Row = z.object({
  seq: z.number().int(),
  at: z.string(),
  card: z.string().nullable(),
  kind: EventKind,
  actor: EventActor,
  data: z.string(),
});

/** The events a reader will not skim past. */
const WARNING_KINDS: ReadonlySet<string> = new Set(["quota.refused", "heart.stopped"]);

function parseData(raw: string): Record<string, unknown> {
  try {
    const v: unknown = JSON.parse(raw);
    return v !== null && typeof v === "object" ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** How much an event matters: an incident carries its own severity; refusals and outages warn. */
export function severityOf(kind: EventKind, data: Record<string, unknown>): ActivitySeverity {
  if (kind === "incident.changed") {
    const s = data.severity;
    return s === "critical" || s === "warning" ? s : "info";
  }
  if (WARNING_KINDS.has(kind)) return "warning";
  if (kind === "connectivity.changed") return data.state === "online" ? "info" : "warning";
  if (kind === "command.run") return data.result === "ok" ? "info" : "warning";
  return "info";
}

const word = (v: unknown): string => (typeof v === "string" || typeof v === "number" ? String(v) : "?");

/** One line for an event, from ids and statuses only (event data holds nothing else). */
export function lineOf(kind: EventKind, data: Record<string, unknown>): string {
  switch (kind) {
    case "card.status_changed":
      return `moved ${data.from ? `${word(data.from)} → ` : "to "}${word(data.to)}`;
    case "card.merged":
      return `merged in pull request #${word(data.pr)}`;
    case "card.phase_changed":
      return `${word(data.phase)} ${word(data.state)}`;
    case "incident.changed":
      return `incident #${word(data.incident)} (${word(data.detector)}) ${data.from ? `${word(data.from)} → ` : "opened as "}${word(data.to)}`;
    case "command.run":
      return `command ${word(data.command)}: ${word(data.result)}`;
    case "quota.refused":
      return `${word(data.runtime)} refused work: ${word(data.window)} window used up`;
    case "connectivity.changed":
      return `connectivity ${word(data.state)}`;
    case "heart.started":
    case "heart.stopped":
      return `${kind.slice(6)} ${word(data.version)}`;
    default:
      return kind;
  }
}

/** Rows read per round trip while filtering by severity, which the database cannot do. */
const CHUNK = 200;
/** Most rows looked at for one page, so a rare filter cannot scan the whole log. */
const SCAN_LIMIT = 5_000;

/** The Activity API (HEART-135): the event log newest first, and the project's open incidents. */
export function activityRoutes(app: Hono, d: ActivityRoutesDeps): void {
  const page = (project: string, q: ActivityQuery): ActivityPage => {
    const rows: ActivityRow[] = [];
    let before = q.before ?? Number.MAX_SAFE_INTEGER;
    let scanned = 0;
    for (;;) {
      const where = ["project = ?", "seq < ?"];
      const args: (string | number)[] = [project, before];
      if (q.card) {
        where.push("card = ?");
        args.push(q.card);
      }
      if (q.kind) {
        where.push("kind = ?");
        args.push(q.kind);
      }
      const chunk = d
        .db()
        .all<unknown>(
          `SELECT * FROM events WHERE ${where.join(" AND ")} ORDER BY seq DESC LIMIT ?`,
          ...args,
          CHUNK,
        )
        .map((r) => Row.safeParse(r))
        .flatMap((r) => (r.success ? [r.data] : []));
      for (const r of chunk) {
        before = r.seq;
        const data = parseData(r.data);
        const severity = severityOf(r.kind, data);
        if (q.severity && severity !== q.severity) continue;
        if (rows.length === q.limit) return { rows, next: rows[rows.length - 1]?.seq ?? null };
        rows.push({
          seq: r.seq,
          at: r.at,
          kind: r.kind,
          card: r.card,
          actor: r.actor,
          severity,
          text: lineOf(r.kind, data),
        });
      }
      scanned += CHUNK;
      if (chunk.length < CHUNK || scanned >= SCAN_LIMIT) return { rows, next: null };
    }
  };

  app.get("/api/projects/:slug/activity", (c) => {
    const slug = c.req.param("slug");
    if (!d.hasProject(slug)) return c.json({ error: `no project ${slug}` }, 404);
    const query = ActivityQuery.safeParse(c.req.query());
    if (!query.success) return c.json({ error: "card, kind, severity, before or limit is invalid" }, 400);
    return c.json(page(slug, query.data));
  });

  app.get("/api/projects/:slug/incidents", (c) => {
    const slug = c.req.param("slug");
    if (!d.hasProject(slug)) return c.json({ error: `no project ${slug}` }, 404);
    const view: IncidentsView = {
      incidents: d
        .incidents()
        .open()
        .filter((i) => i.project === slug || i.project === ""),
      operator: d.operatorModes?.(slug) ?? [],
    };
    return c.json(view);
  });
}
