import { z } from "zod";
import { isoTime, projectsOf } from "./scope";
import { defineTool } from "./types";

interface NotificationRow {
  event: string;
  level: string;
  title: string;
  body: string;
  url: string | null;
  read: number;
  at: string;
}

interface DigestRow {
  project: string;
  kind: string;
  card_id: string | null;
  title: string;
  detail: string;
  created_at: string;
  acknowledged_at: string | null;
}

/** The most entries one call reads from each source, newest first. */
const LIMIT = 500;

const inspectNotifications = defineTool({
  name: "inspect_notifications",
  description:
    "List the notifications boros sent the user and the digest entries it recorded since a time, newest first, optionally only one event type (or digest kind) or those about one card.",
  input: {
    since: z.string().max(40).describe("ISO time, e.g. 2026-12-01T00:00:00Z."),
    event: z
      .string()
      .max(60)
      .optional()
      .describe("A notification event such as card.blocked, or a digest entry kind."),
    card: z.string().max(40).optional().describe("Only entries about this card id."),
    project: z
      .string()
      .max(80)
      .optional()
      .describe("Digest entries of this project; a project's own session may leave it out."),
  },
  run(ctx, input) {
    const since = isoTime(input.since);
    if (since === null)
      return `"${input.since}" is not a time: give an ISO time such as 2026-12-01T00:00:00Z.`;
    const reach = projectsOf(ctx, input.project);
    if (typeof reach === "string") return reach;
    const card = input.card ?? null;
    const notifications = ctx.db.all<NotificationRow>(
      `SELECT event, level, title, body, url, read, at FROM notifications
       WHERE at >= ? AND (? IS NULL OR event = ?)
         AND (? IS NULL OR instr(title, ?) > 0 OR instr(body, ?) > 0 OR instr(COALESCE(url, ''), ?) > 0)
       ORDER BY at DESC LIMIT ${LIMIT}`,
      since,
      input.event ?? null,
      input.event ?? null,
      card,
      card ?? "",
      card ?? "",
      card ?? "",
    );
    const digest = ctx.db.all<DigestRow>(
      `SELECT project, kind, card_id, title, detail, created_at, acknowledged_at FROM digest_items
       WHERE created_at >= ? AND (? IS NULL OR project = ?) AND (? IS NULL OR kind = ?) AND (? IS NULL OR card_id = ?)
       ORDER BY created_at DESC LIMIT ${LIMIT}`,
      since,
      reach.project,
      reach.project,
      input.event ?? null,
      input.event ?? null,
      card,
      card,
    );
    const entries = [
      ...notifications.map((n) => ({
        at: n.at,
        text: `[${n.at}] notification ${n.event} (${n.level}${n.read ? ", read" : ""}): ${n.title} — ${n.body}${n.url ? ` (${n.url})` : ""}`,
      })),
      ...digest.map((d) => ({
        at: d.created_at,
        text: `[${d.created_at}] digest ${d.project} ${d.kind}${d.card_id ? ` ${d.card_id}` : ""}${d.acknowledged_at ? " (acknowledged)" : ""}: ${d.title} — ${d.detail}`,
      })),
    ].sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
    if (entries.length === 0) return `No notification or digest entry since ${since}.`;
    return [`${entries.length} entr(ies) since ${since}, newest first:`, ...entries.map((e) => e.text)].join(
      "\n",
    );
  },
});

export const notificationTools = [inspectNotifications];
