import type { Card } from "@boros/shared";
import type { Db } from "../db/database";

/** How long one run of a past card took, with what the estimate groups it by. */
export interface RunSample {
  type: string;
  risk: string;
  minutes: number;
}

/** Without enough history a card is assumed to run this long: long enough that a drain never bets on it. */
export const DEFAULT_RUN_MINUTES = 60;
/** Fewer samples than this in a group say too little: the estimate falls back to a wider group. */
export const MIN_SAMPLES = 3;
/** Only the latest runs of a project count: how long cards take changes with the project. */
const HISTORY_LIMIT = 100;

/** The 80th percentile (nearest rank) of a non-empty list. */
export function p80(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.ceil(0.8 * sorted.length);
  return sorted[Math.max(0, rank - 1)] ?? 0;
}

/**
 * How long a card's run is expected to take, in minutes: the p80 of past runs of cards of the same type and risk,
 * else of the same type, else of the whole project, else the conservative default.
 */
export function estimateMinutes(card: Pick<Card, "type" | "risk">, history: RunSample[]): number {
  const groups = [
    history.filter((s) => s.type === card.type && s.risk === card.risk),
    history.filter((s) => s.type === card.type),
    history,
  ];
  const group = groups.find((g) => g.length >= MIN_SAMPLES);
  return group ? p80(group.map((s) => s.minutes)) : DEFAULT_RUN_MINUTES;
}

/**
 * Whether a run started at `startedAt` (ms) is expected to end by `deadline` (ms). A run already past its estimate
 * says nothing about when it ends, so it is not expected to end in time.
 */
export function endsBy(startedAt: number, minutes: number, now: number, deadline: number): boolean {
  const end = startedAt + minutes * 60_000;
  return end >= now && end <= deadline;
}

/**
 * The project's past card runs: each fang session that ended is one run, from its start to its end (a fang session
 * lasts from the card's start to its merge). Type and risk come from the card cache.
 */
export function runHistory(db: Db, project: string): RunSample[] {
  const rows = db.all<{ started_at: string; ended_at: string; json: string | null }>(
    `SELECT s.started_at, s.ended_at, c.json FROM sessions s
     LEFT JOIN cards c ON c.project = s.project AND c.id = s.card_id
     WHERE s.project = ? AND s.kind = 'fang' AND s.card_id IS NOT NULL AND s.ended_at IS NOT NULL
     ORDER BY s.ended_at DESC LIMIT ?`,
    project,
    HISTORY_LIMIT,
  );
  return rows.flatMap((r) => {
    const minutes = (Date.parse(r.ended_at) - Date.parse(r.started_at)) / 60_000;
    if (!Number.isFinite(minutes) || minutes < 0) return [];
    const card = parseCard(r.json);
    return [{ type: card.type, risk: card.risk, minutes }];
  });
}

/** Type and risk of a cached card; a session whose card is not cached only counts in the project's group. */
function parseCard(json: string | null): { type: string; risk: string } {
  if (!json) return { type: "", risk: "" };
  try {
    const value: unknown = JSON.parse(json);
    if (typeof value !== "object" || value === null) return { type: "", risk: "" };
    const type = "type" in value && typeof value.type === "string" ? value.type : "";
    const risk = "risk" in value && typeof value.risk === "string" ? value.risk : "";
    return { type, risk };
  } catch {
    // A corrupt cache row carries no type: the run still counts for the project as a whole.
    return { type: "", risk: "" };
  }
}
