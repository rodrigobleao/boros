import { type CardStatus, EVENT_DATA } from "@boros/shared";
import { z } from "zod";
import type { Db } from "../db/database";
import { listedKey } from "../heart/support";
import type {
  BlockedWait,
  DecisionWait,
  HeartStart,
  Interval,
  ReadyWait,
  Release,
  SloInputs,
  SloThresholds,
} from "./slo";
import { sloWindow } from "./slo";

/**
 * Gathers the SLOs' inputs (boros#372) from the event log, and from the heart's tables where the log has no data yet:
 * the decision ledger, the escalation ladder (FIX-61), the cached cards and the time of each project's last listing.
 */
export interface SloSourceDeps {
  db: Pick<Db, "all" | "kvGet">;
  now: () => Date;
  /** The registered projects' slugs: each gives a board sample. */
  projects: () => string[];
  /** The published releases (`git for-each-ref` of the release checkout's tags, read by `parseTagDates`). */
  releases: () => Release[];
}

/** Statuses during which a card is worked on: the heart is not idle. */
const BUSY: readonly CardStatus[] = ["in_progress", "review", "merging"];
/** Statuses a decision or approval waits in. */
const ASKING: readonly CardStatus[] = ["needs_decision", "awaiting_approval"];
/** Statuses a wait for an answer moves back to when its question was dropped unanswered. */
const DROPPED: readonly CardStatus[] = ["ready", "backlog"];

const StatusRow = z.object({ at: z.string(), project: z.string(), card: z.string(), data: z.string() });
const SystemRow = z.object({ at: z.string(), kind: z.string(), data: z.string() });

/** One stretch of a card in one status, read from its card.status_changed events. */
export interface StatusStint {
  project: string;
  card: string;
  status: CardStatus;
  from: number;
  /** When it left the status, and for which one; null while it is still in it. */
  to: number | null;
  next: CardStatus | null;
}

/** A stored JSON column; null when it does not parse (a row this release cannot read is skipped, not fatal). */
function json(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** Each card's stints in its statuses, from the card.status_changed events since `since` (epoch ms). */
export function statusStints(db: Pick<Db, "all">, since: number): StatusStint[] {
  const rows = db.all<unknown>(
    "SELECT at, project, card, data FROM events WHERE kind = 'card.status_changed' AND card IS NOT NULL AND at >= ? ORDER BY seq",
    new Date(since).toISOString(),
  );
  const open = new Map<string, StatusStint>();
  const stints: StatusStint[] = [];
  for (const raw of rows) {
    const row = StatusRow.safeParse(raw);
    const data = row.success ? EVENT_DATA["card.status_changed"].safeParse(json(row.data.data)) : null;
    if (!row.success || !data?.success) continue;
    const at = Date.parse(row.data.at);
    const key = `${row.data.project}/${row.data.card}`;
    const previous = open.get(key);
    if (previous) {
      previous.to = at;
      previous.next = data.data.to;
    }
    const stint: StatusStint = {
      project: row.data.project,
      card: row.data.card,
      status: data.data.to,
      from: at,
      to: null,
      next: null,
    };
    open.set(key, stint);
    stints.push(stint);
  }
  return stints;
}

/** The system events of `kinds` up to `until`, oldest first, with their time and parsed data. */
function systemEvents(
  db: Pick<Db, "all">,
  kinds: string[],
  until: number,
): { at: number; kind: string; data: unknown }[] {
  return db
    .all<unknown>(
      `SELECT at, kind, data FROM events WHERE card IS NULL AND kind IN (${kinds.map(() => "?").join(", ")}) AND at <= ? ORDER BY seq`,
      ...kinds,
      new Date(until).toISOString(),
    )
    .flatMap((raw) => {
      const row = SystemRow.safeParse(raw);
      return row.success
        ? [{ at: Date.parse(row.data.at), kind: row.data.kind, data: json(row.data.data) }]
        : [];
    });
}

/** The intervals during which `on` holds, from a sequence of state changes (`on` before the first: false). */
function intervalsOf(changes: { at: number; on: boolean }[]): Interval[] {
  const out: Interval[] = [];
  let open: Interval | null = null;
  for (const c of changes) {
    if (c.on && !open) {
      open = { from: c.at, to: null };
      out.push(open);
    } else if (!c.on && open) {
      open.to = c.at;
      open = null;
    }
  }
  return out;
}

/** When boros did not eat (paused, idle, or no eat.changed recorded yet): self-consumption was off. */
export function notEating(db: Pick<Db, "all">, now: number): Interval[] {
  const changes = systemEvents(db, ["eat.changed"], now).flatMap((e) => {
    const data = EVENT_DATA["eat.changed"].safeParse(e.data);
    return data.success ? [{ at: e.at, on: data.data.state !== "eating" }] : [];
  });
  return intervalsOf([{ at: 0, on: true }, ...changes]);
}

/** When GitHub could not be reached (offline or GitHub down). */
export function offline(db: Pick<Db, "all">, now: number): Interval[] {
  const changes = systemEvents(db, ["connectivity.changed"], now).flatMap((e) => {
    const data = EVENT_DATA["connectivity.changed"].safeParse(e.data);
    return data.success ? [{ at: e.at, on: data.data.state !== "online" }] : [];
  });
  return intervalsOf(changes);
}

/**
 * When a runtime had no quota: from a quota.refused until the quota.reset of the same runtime and window, or until the
 * refusal's resetsAt when no reset was recorded, or until the next refusal of the same runtime and window.
 */
export function quotaOut(db: Pick<Db, "all">, now: number): Interval[] {
  const out: Interval[] = [];
  const open = new Map<string, Interval>();
  for (const e of systemEvents(db, ["quota.refused", "quota.reset"], now)) {
    if (e.kind === "quota.refused") {
      const data = EVENT_DATA["quota.refused"].safeParse(e.data);
      if (!data.success) continue;
      const key = `${data.data.runtime}/${data.data.window}`;
      const resetsAt = data.data.resetsAt ? Date.parse(data.data.resetsAt) : null;
      // A new refusal for the same runtime and window (its reset time changed) replaces the open one: that one ends here.
      const previous = open.get(key);
      if (previous && (previous.to === null || previous.to > e.at)) previous.to = e.at;
      const interval: Interval = { from: e.at, to: resetsAt !== null && resetsAt > e.at ? resetsAt : null };
      open.set(key, interval);
      out.push(interval);
    } else {
      const data = EVENT_DATA["quota.reset"].safeParse(e.data);
      if (!data.success) continue;
      const key = `${data.data.runtime}/${data.data.window}`;
      const interval = open.get(key);
      if (interval && (interval.to === null || interval.to > e.at)) interval.to = e.at;
      open.delete(key);
    }
  }
  return out;
}

/** The heart's starts, from its heart.started events. */
export function heartStarts(db: Pick<Db, "all">, now: number): HeartStart[] {
  return systemEvents(db, ["heart.started"], now).flatMap((e) => {
    const data = EVENT_DATA["heart.started"].safeParse(e.data);
    return data.success ? [{ version: data.data.version, at: e.at }] : [];
  });
}

/** Decisions recorded in the ledger, by card. */
function decisionTimes(db: Pick<Db, "all">, since: number): Map<string, number[]> {
  const rows = db.all<{ project: string; card_id: string; created_at: string }>(
    "SELECT project, card_id, created_at FROM decisions WHERE created_at >= ?",
    new Date(since).toISOString(),
  );
  const out = new Map<string, number[]>();
  for (const r of rows) {
    const key = `${r.project}/${r.card_id}`;
    out.set(key, [...(out.get(key) ?? []), Date.parse(r.created_at)]);
  }
  return out;
}

/**
 * (1) Each wait for a decision or an approval. It lost its question when it went back to Ready or the backlog (a
 * restart dropped its waiter) with no decision recorded for the card meanwhile.
 */
export function decisionWaits(stints: StatusStint[], decided: Map<string, number[]>): DecisionWait[] {
  return stints
    .filter((s) => ASKING.includes(s.status))
    .map((s) => {
      const times = decided.get(`${s.project}/${s.card}`) ?? [];
      const recorded = times.some((t) => t >= s.from && (s.to === null || t <= s.to));
      const dropped = s.next !== null && DROPPED.includes(s.next);
      return {
        project: s.project,
        card: s.card,
        askedAt: s.from,
        endedAt: s.to,
        answered: recorded || !dropped,
      };
    });
}

/** The cards that wait for other cards (`dependsOn`): Ready is not startable for them, so their wait is excused. */
function dependentCards(db: Pick<Db, "all">): Set<string> {
  const out = new Set<string>();
  for (const r of db.all<{ project: string; id: string; json: string }>(
    "SELECT project, id, json FROM cards",
  )) {
    const card = z.object({ dependsOn: z.array(z.string()).optional() }).safeParse(json(r.json));
    if (card.success && (card.data.dependsOn?.length ?? 0) > 0) out.add(`${r.project}/${r.id}`);
  }
  return out;
}

/** (4) Each Ready stint of a card that waits for no other card. */
export function readyWaits(stints: StatusStint[], dependent: Set<string>): ReadyWait[] {
  return stints
    .filter((s) => s.status === "ready" && !dependent.has(`${s.project}/${s.card}`))
    .map((s) => ({ project: s.project, card: s.card, readyAt: s.from, endedAt: s.to }));
}

/** When a card was being worked on, anywhere: the heart was not idle. */
export function busy(stints: StatusStint[]): Interval[] {
  return stints.filter((s) => BUSY.includes(s.status)).map((s) => ({ from: s.from, to: s.to }));
}

/** (5) Each blocked stint, remedied by the first escalation ladder step after it began or by leaving blocked. */
export function blockedWaits(stints: StatusStint[], db: Pick<Db, "all">): BlockedWait[] {
  const climbs = new Map<string, number[]>();
  for (const r of db.all<{ project: string; card_id: string; climbed_at: string }>(
    "SELECT project, card_id, climbed_at FROM autopilot_ladder",
  )) {
    const key = `${r.project}/${r.card_id}`;
    climbs.set(key, [...(climbs.get(key) ?? []), Date.parse(r.climbed_at)]);
  }
  return stints
    .filter((s) => s.status === "blocked")
    .map((s) => {
      const steps = (climbs.get(`${s.project}/${s.card}`) ?? []).filter(
        (t) => t >= s.from && (s.to === null || t <= s.to),
      );
      const remedies = [...steps, ...(s.to === null ? [] : [s.to])];
      return {
        project: s.project,
        card: s.card,
        blockedAt: s.from,
        remediedAt: remedies.length > 0 ? Math.min(...remedies) : null,
      };
    });
}

/**
 * Reads `git for-each-ref --format='%(refname:short) %(creatordate:iso-strict)' refs/tags` output: each `vX.Y.Z` tag
 * with its date. Other lines are skipped.
 */
export function parseTagDates(output: string): Release[] {
  return output.split("\n").flatMap((line) => {
    const m = /^(v\d+\.\d+\.\d+)\s+(\S+)$/.exec(line.trim());
    const at = m?.[2] ? Date.parse(m[2]) : Number.NaN;
    return m?.[1] && !Number.isNaN(at) ? [{ version: m[1], at }] : [];
  });
}

/**
 * The SLOs' inputs at `deps.now()`. The event log is read back two windows, so that a wait that began before the
 * window and ended in it is whole. The board is sampled now, from each project's last listing: the log records no
 * listing yet.
 */
export function sloInputs(deps: SloSourceDeps, t: SloThresholds): SloInputs {
  const now = deps.now().getTime();
  const since = now - 2 * (now - sloWindow(now, t.windowDays).from);
  const stints = statusStints(deps.db, since);
  const busyNow = busy(stints);
  return {
    now,
    decisions: decisionWaits(stints, decisionTimes(deps.db, since)),
    release: { releases: deps.releases(), starts: heartStarts(deps.db, now), busy: busyNow },
    board: {
      samples: deps.projects().map((project) => {
        const listed = deps.db.kvGet(listedKey(project));
        const listedAt = listed === null ? Number.NaN : Date.parse(listed);
        return { project, at: now, listedAt: Number.isNaN(listedAt) ? null : listedAt };
      }),
      offline: offline(deps.db, now),
    },
    ready: {
      waits: readyWaits(stints, dependentCards(deps.db)),
      excused: [...notEating(deps.db, now), ...quotaOut(deps.db, now), ...busyNow],
    },
    blocked: blockedWaits(stints, deps.db),
  };
}
