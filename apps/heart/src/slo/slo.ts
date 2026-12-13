import type { Settings } from "@boros/shared";

/**
 * boros's own service level objectives (boros#372). Five SLOs, each measured over a rolling window (7 days by default)
 * as the share of good outcomes among those counted, against a target ratio. The error budget is the share of bad
 * outcomes the target allows; an SLO whose bad outcomes exceed it is burned.
 *
 * Every function here is pure: the inputs (intervals, waits, samples, the clock) come as plain data, gathered by
 * `sources.ts` from the event log and the heart's tables. HEART-36's circuit breakers stay separate.
 */

/** The five SLOs, in the order they are reported. */
export const SLO_IDS = ["decisions", "release", "board", "ready", "blocked"] as const;
export type SloId = (typeof SLO_IDS)[number];

/**
 * The thresholds of the SLOs: the `slo` settings section (packages/shared/src/settings/slo.ts). Each `target` is the
 * share of good outcomes, 0..1.
 */
export type SloThresholds = Settings["slo"];

/** A stretch of time, `to` excluded; `to` null while it lasts. Times are epoch milliseconds. */
export interface Interval {
  from: number;
  to: number | null;
}

/** (1) A card that waited for an approval or a decision: `endedAt` null while it still waits. */
export interface DecisionWait {
  project: string;
  card: string;
  askedAt: number;
  endedAt: number | null;
  /** Whether the wait ended with an answer; a wait that ended without one lost it. */
  answered: boolean;
}

/** (2) A release, and when it was published. */
export interface Release {
  version: string;
  at: number;
}

/** (2) The heart started running `version` at `at`. */
export interface HeartStart {
  version: string;
  at: number;
}

export interface ReleaseInput {
  releases: Release[];
  starts: HeartStart[];
  /** When the heart was not idle (a card running): it may lag behind a release then. */
  busy: Interval[];
}

/** (3) At `at`, the board held GitHub's list as of `listedAt` (null: never listed). */
export interface BoardSample {
  project: string;
  at: number;
  listedAt: number | null;
}

export interface BoardInput {
  samples: BoardSample[];
  /** When GitHub could not be reached: the board cannot be fresh then, and it is not boros's miss. */
  offline: Interval[];
}

/** (4) A card that was Ready from `readyAt` until `endedAt` (started or moved; null while it is still Ready). */
export interface ReadyWait {
  project: string;
  card: string;
  readyAt: number;
  endedAt: number | null;
}

export interface ReadyInput {
  waits: ReadyWait[];
  /**
   * When a Ready card may wait: boros not eating (self-consumption off), no quota, or busy with another card. Only the
   * rest of a wait counts against the threshold.
   */
  excused: Interval[];
}

/** (5) A card blocked at `blockedAt`, remedied at `remediedAt` (a new status or the ladder's question; null: not yet). */
export interface BlockedWait {
  project: string;
  card: string;
  blockedAt: number;
  remediedAt: number | null;
}

/** Everything the SLOs are computed from. */
export interface SloInputs {
  now: number;
  decisions: DecisionWait[];
  release: ReleaseInput;
  board: BoardInput;
  ready: ReadyInput;
  blocked: BlockedWait[];
}

/** One SLO's measurement over its window. */
export interface SloResult {
  id: SloId;
  /** Share of good outcomes the SLO asks for, 0..1. */
  target: number;
  /** Share of good outcomes measured, 0..1 (1 when nothing was counted). */
  value: number;
  /** Outcomes counted in the window, and how many were bad. */
  total: number;
  bad: number;
  /** Share of the error budget left, 0..1. */
  budgetLeft: number;
  /** The bad outcomes exceed what the target allows. */
  burned: boolean;
  /** The window, as ISO 8601 instants. */
  window: { from: string; to: string };
}

export interface SloReport {
  at: string;
  slos: SloResult[];
  /** Whether any SLO is burned. */
  burned: boolean;
}

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** Time-based SLOs are sampled once per minute of the window. */
const SAMPLE_MS = MINUTE;

/** Builds one SLO's result from its counts: the error budget is the share of bad outcomes the target allows. */
export function sloResult(
  id: SloId,
  target: number,
  total: number,
  bad: number,
  window: Interval,
): SloResult {
  const allowed = (1 - target) * total;
  const budgetLeft = total === 0 || bad === 0 ? 1 : allowed <= 0 ? 0 : Math.max(0, 1 - bad / allowed);
  return {
    id,
    target,
    value: total === 0 ? 1 : (total - bad) / total,
    total,
    bad,
    budgetLeft,
    burned: bad > 0 && bad > allowed,
    window: {
      from: new Date(window.from).toISOString(),
      to: new Date(window.to ?? window.from).toISOString(),
    },
  };
}

/** The window ending at `now`. */
export function sloWindow(now: number, windowDays: number): { from: number; to: number } {
  return { from: now - windowDays * DAY, to: now };
}

function inWindow(t: number, w: { from: number; to: number }): boolean {
  return t >= w.from && t <= w.to;
}

function covers(intervals: Interval[], t: number): boolean {
  return intervals.some((i) => t >= i.from && (i.to === null || t < i.to));
}

/** How long [from, to) lies outside every interval of `excused`. */
export function uncoveredMs(from: number, to: number, excused: Interval[]): number {
  if (to <= from) return 0;
  const cuts = excused
    .map((i) => ({ from: Math.max(from, i.from), to: Math.min(to, i.to ?? to) }))
    .filter((i) => i.to > i.from)
    .sort((a, b) => a.from - b.from);
  let covered = 0;
  let end = from;
  for (const c of cuts) {
    const start = Math.max(c.from, end);
    if (c.to > start) {
      covered += c.to - start;
      end = c.to;
    }
  }
  return to - from - covered;
}

/** `X.Y.Z` (with an optional `v` and any suffix) as comparable numbers; null for anything else. */
export function parseVersion(version: string): [number, number, number] | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(version.trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

function newer(a: [number, number, number], b: [number, number, number]): boolean {
  return a[0] - b[0] > 0 || (a[0] === b[0] && (a[1] - b[1] > 0 || (a[1] === b[1] && a[2] > b[2])));
}

/**
 * (1) Zero lost approvals or user decisions: each wait that ended in the window counts, and one that ended without an
 * answer is bad.
 */
export function decisionsSlo(waits: DecisionWait[], t: SloThresholds, now: number): SloResult {
  const w = sloWindow(now, t.windowDays);
  const ended = waits.filter((d) => d.endedAt !== null && inWindow(d.endedAt, w));
  return sloResult("decisions", t.decisions.target, ended.length, ended.filter((d) => !d.answered).length, w);
}

/**
 * (2) The running heart is at most `maxLagMinutes` behind the newest release while idle (ADR 0042). Sampled each minute
 * of the window while the heart runs and is idle: a sample is bad when a release newer than the running version was
 * published more than `maxLagMinutes` before it.
 */
export function releaseSlo(input: ReleaseInput, t: SloThresholds, now: number): SloResult {
  const w = sloWindow(now, t.windowDays);
  const lag = t.release.maxLagMinutes * MINUTE;
  const starts = [...input.starts].sort((a, b) => a.at - b.at);
  const releases = input.releases
    .map((r) => ({ at: r.at, version: parseVersion(r.version) }))
    .filter((r): r is { at: number; version: [number, number, number] } => r.version !== null);
  let total = 0;
  let bad = 0;
  let current = -1;
  for (let at = w.from; at <= w.to; at += SAMPLE_MS) {
    while (current + 1 < starts.length && (starts[current + 1]?.at ?? Number.POSITIVE_INFINITY) <= at)
      current++;
    const running = starts[current];
    const version = running ? parseVersion(running.version) : null;
    if (!version || covers(input.busy, at)) continue;
    total++;
    if (releases.some((r) => r.at <= at - lag && newer(r.version, version))) bad++;
  }
  return sloResult("release", t.release.target, total, bad, w);
}

/**
 * (3) The board is fresh within `maxStaleSeconds` of GitHub: each sample taken in the window while GitHub was
 * reachable counts, and one whose list is older than that (or that was never listed) is bad.
 */
export function boardSlo(input: BoardInput, t: SloThresholds, now: number): SloResult {
  const w = sloWindow(now, t.windowDays);
  const stale = t.board.maxStaleSeconds * 1000;
  const counted = input.samples.filter((s) => inWindow(s.at, w) && !covers(input.offline, s.at));
  const bad = counted.filter((s) => s.listedAt === null || s.at - s.listedAt > stale).length;
  return sloResult("board", t.board.target, counted.length, bad, w);
}

/**
 * (4) No Ready card with quota available waits more than `maxWaitMinutes` while boros eats: only the time of a wait
 * outside the excused intervals counts. A wait that ended in the window counts; one still open counts once it is over
 * the threshold, as a bad one.
 */
export function readySlo(input: ReadyInput, t: SloThresholds, now: number): SloResult {
  const w = sloWindow(now, t.windowDays);
  const max = t.ready.maxWaitMinutes * MINUTE;
  let total = 0;
  let bad = 0;
  for (const r of input.waits) {
    const end = r.endedAt ?? now;
    const waited = uncoveredMs(r.readyAt, end, input.excused);
    const over = waited > max;
    if (r.endedAt === null ? over : inWindow(r.endedAt, w)) {
      total++;
      if (over) bad++;
    }
  }
  return sloResult("ready", t.ready.target, total, bad, w);
}

/**
 * (5) A blocked card gets a remedy within `remedyMinutes`: a remedy in the window counts, and one still missing counts
 * once it is late, as a bad one.
 */
export function blockedSlo(waits: BlockedWait[], t: SloThresholds, now: number): SloResult {
  const w = sloWindow(now, t.windowDays);
  const max = t.blocked.remedyMinutes * MINUTE;
  let total = 0;
  let bad = 0;
  for (const b of waits) {
    const late = (b.remediedAt ?? now) - b.blockedAt > max;
    if (b.remediedAt === null ? late : inWindow(b.remediedAt, w)) {
      total++;
      if (late) bad++;
    }
  }
  return sloResult("blocked", t.blocked.target, total, bad, w);
}

/** The five SLOs over their window ending at `inputs.now`. */
export function computeSlos(inputs: SloInputs, t: SloThresholds): SloReport {
  const { now } = inputs;
  const slos = [
    decisionsSlo(inputs.decisions, t, now),
    releaseSlo(inputs.release, t, now),
    boardSlo(inputs.board, t, now),
    readySlo(inputs.ready, t, now),
    blockedSlo(inputs.blocked, t, now),
  ];
  return { at: new Date(now).toISOString(), slos, burned: slos.some((s) => s.burned) };
}
