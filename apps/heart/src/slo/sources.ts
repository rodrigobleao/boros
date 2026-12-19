import { type CardStatus, EVENT_DATA } from "@boros/shared";
import { z } from "zod";
import type { Db } from "../db/database";
import { type BoardHistory, boardSamples } from "./board-samples";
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
 * the decision ledger, the escalation ladder's questions (FIX-61) and the cached cards.
 */
export interface SloSourceDeps {
  db: Pick<Db, "all">;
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
 * When a runtime had no quota: from a quota.refused until the first of the quota.reset of the same runtime and window,
 * the refusal's resetsAt, and the next refusal of the same runtime and window (its reset time changed). The heart also
 * forgets a refusal without recording a reset when the runtime's limits change (quota.limits_changed) and when it
 * restarts (its record of refusals is in memory), and records a new one if the runtime is still out: so a refusal
 * ends at a change of limits, and one with no reset time at the next heart.started. Without that, a refusal whose
 * reset was never recorded would excuse every later Ready wait.
 */
export function quotaOut(db: Pick<Db, "all">, now: number): Interval[] {
  const out: Interval[] = [];
  const open = new Map<string, Interval>();
  const close = (key: string, at: number): void => {
    const interval = open.get(key);
    if (interval && (interval.to === null || interval.to > at)) interval.to = at;
    open.delete(key);
  };
  const kinds = ["quota.refused", "quota.reset", "quota.limits_changed", "heart.started"];
  for (const e of systemEvents(db, kinds, now)) {
    if (e.kind === "quota.refused") {
      const data = EVENT_DATA["quota.refused"].safeParse(e.data);
      if (!data.success) continue;
      const key = `${data.data.runtime}/${data.data.window}`;
      const resetsAt = data.data.resetsAt ? Date.parse(data.data.resetsAt) : null;
      close(key, e.at);
      const interval: Interval = { from: e.at, to: resetsAt !== null && resetsAt > e.at ? resetsAt : null };
      open.set(key, interval);
      out.push(interval);
    } else if (e.kind === "quota.reset") {
      const data = EVENT_DATA["quota.reset"].safeParse(e.data);
      if (data.success) close(`${data.data.runtime}/${data.data.window}`, e.at);
    } else if (e.kind === "quota.limits_changed") {
      const data = EVENT_DATA["quota.limits_changed"].safeParse(e.data);
      if (!data.success) continue;
      for (const key of [...open.keys()]) if (key.startsWith(`${data.data.runtime}/`)) close(key, e.at);
    } else {
      for (const [key, interval] of [...open]) if (interval.to === null) close(key, e.at);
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

const ListedRow = z.object({ at: z.string(), data: z.string() });
const EatRow = z.object({ at: z.string(), project: z.string(), data: z.string() });

/**
 * Each project's board listings (`board.listed`) in `[from, to]`, with the last one before `from`: the board a
 * window's first minutes held.
 */
export function boardListings(
  db: Pick<Db, "all">,
  projects: string[],
  from: number,
  to: number,
): Map<string, number[]> {
  const out = new Map<string, number[]>(projects.map((p) => [p, []]));
  const add = (raw: unknown): void => {
    const row = ListedRow.safeParse(raw);
    const data = row.success ? EVENT_DATA["board.listed"].safeParse(json(row.data.data)) : null;
    if (!row.success || !data?.success) return;
    out.get(data.data.project)?.push(Date.parse(row.data.at));
  };
  for (const project of projects)
    for (const raw of db.all<unknown>(
      `SELECT at, data FROM events WHERE card IS NULL AND kind = 'board.listed' AND at < ?
         AND json_extract(data, '$.project') = ? ORDER BY at DESC LIMIT 1`,
      new Date(from).toISOString(),
      project,
    ))
      add(raw);
  for (const raw of db.all<unknown>(
    "SELECT at, data FROM events WHERE card IS NULL AND kind = 'board.listed' AND at >= ? AND at <= ? ORDER BY seq",
    new Date(from).toISOString(),
    new Date(to).toISOString(),
  ))
    add(raw);
  return out;
}

/** When the user basked each project (its eat paused with reason `bask`), from its eat.changed events. */
export function baskedProjects(db: Pick<Db, "all">, now: number): Map<string, Interval[]> {
  const changes = new Map<string, { at: number; on: boolean }[]>();
  for (const raw of db.all<unknown>(
    "SELECT at, project, data FROM events WHERE card IS NULL AND kind = 'eat.changed' AND at <= ? ORDER BY seq",
    new Date(now).toISOString(),
  )) {
    const row = EatRow.safeParse(raw);
    const data = row.success ? EVENT_DATA["eat.changed"].safeParse(json(row.data.data)) : null;
    if (!row.success || !data?.success) continue;
    const on = data.data.state === "paused" && data.data.reason === "bask";
    changes.set(row.data.project, [
      ...(changes.get(row.data.project) ?? []),
      { at: Date.parse(row.data.at), on },
    ]);
  }
  return new Map([...changes].map(([project, c]) => [project, intervalsOf(c)]));
}

/** What the board SLO of the window ending at `now` is measured from, read back from the event log. */
export function boardHistory(
  db: Pick<Db, "all">,
  projects: string[],
  t: SloThresholds,
  now: number,
): BoardHistory {
  const w = sloWindow(now, t.windowDays);
  return { projects, listings: boardListings(db, projects, w.from, w.to), basked: baskedProjects(db, now) };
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

/**
 * The stop causes of a CI that failed on infrastructure (boros#1421's classification) rather than on the change: a card
 * blocked for one is not boros's failure to remedy, so it is no sample of the blocked SLO (boros#1451).
 */
const INFRA_STOPS = ["ci_infrastructure", "ci_cancelled"];

/** How far a stop row may be from the blocked status it caused: both are written by the same stop. */
const STOP_SLACK_MS = 5 * 60_000;

/** Each card's stops (card_stops), with their cause. */
function cardStops(db: Pick<Db, "all">): Map<string, { at: number; cause: string }[]> {
  const out = new Map<string, { at: number; cause: string }[]>();
  for (const r of db.all<{ project: string; card_id: string; cause: string; stopped_at: string }>(
    "SELECT project, card_id, cause, stopped_at FROM card_stops WHERE backfilled = 0",
  )) {
    const key = `${r.project}/${r.card_id}`;
    out.set(key, [...(out.get(key) ?? []), { at: Date.parse(r.stopped_at), cause: r.cause }]);
  }
  return out;
}

/** Whether the stop nearest a blocked stint's start (within STOP_SLACK_MS) was for CI infrastructure. */
function infraStint(s: StatusStint, stops: { at: number; cause: string }[]): boolean {
  let nearest: { at: number; cause: string } | null = null;
  for (const stop of stops) {
    const gap = Math.abs(stop.at - s.from);
    if (gap <= STOP_SLACK_MS && (nearest === null || gap < Math.abs(nearest.at - s.from))) nearest = stop;
  }
  return nearest !== null && INFRA_STOPS.includes(nearest.cause);
}

/**
 * (5) Each blocked stint with its remedy, except a card blocked because its CI failed on infrastructure (boros#1451):
 * the stop recorded with the stint names its cause. The remedy is the first of leaving blocked and the escalation ladder's question to the
 * user. The status log is the history of the ladder's other rungs: a rewrite and a split send the card back to Ready
 * and a cancel cancels it, so each ends the stint. `autopilot_ladder` is not a history (one row per card and
 * situation, overwritten by the next rung), so only its `ask` rows are read: the one rung that leaves the card
 * blocked, and the last of its situation (the card climbs no further after it), so its row is never overwritten.
 */
export function blockedWaits(stints: StatusStint[], db: Pick<Db, "all">): BlockedWait[] {
  const asked = new Map<string, number[]>();
  for (const r of db.all<{ project: string; card_id: string; climbed_at: string }>(
    "SELECT project, card_id, climbed_at FROM autopilot_ladder WHERE step = 'ask'",
  )) {
    const key = `${r.project}/${r.card_id}`;
    asked.set(key, [...(asked.get(key) ?? []), Date.parse(r.climbed_at)]);
  }
  const stops = cardStops(db);
  return stints
    .filter((s) => s.status === "blocked" && !infraStint(s, stops.get(`${s.project}/${s.card}`) ?? []))
    .map((s) => {
      const questions = (asked.get(`${s.project}/${s.card}`) ?? []).filter(
        (t) => t >= s.from && (s.to === null || t <= s.to),
      );
      const remedies = [...questions, ...(s.to === null ? [] : [s.to])];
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
 * window and ended in it is whole. The board is sampled each minute of the window from its recorded listings
 * (boros#1374).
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
      samples: boardSamples(boardHistory(deps.db, deps.projects(), t, now), sloWindow(now, t.windowDays)),
      offline: offline(deps.db, now),
    },
    ready: {
      waits: readyWaits(stints, dependentCards(deps.db)),
      excused: [...notEating(deps.db, now), ...quotaOut(deps.db, now), ...busyNow],
    },
    blocked: blockedWaits(stints, deps.db),
  };
}
