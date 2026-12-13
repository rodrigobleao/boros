import {
  type CardCost,
  DEFAULT_USAGE_RANGE,
  type UsageCardTime,
  type UsagePhaseMedian,
  UsageRange,
  type UsageWindow,
} from "@boros/shared";

const TIME = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short" });

/** A time as this device shows it, e.g. "Dec 5, 2026, 2:00 PM". */
function localTime(iso: string): string {
  const at = Date.parse(iso);
  return Number.isNaN(at) ? iso : TIME.format(at);
}

/**
 * A quota window in words: "42% used"; "unknown since <time>" once its last reading expired (its reset passed, or it
 * is older than the window) with no new one; "unknown" when it was never read.
 */
export function usageText(w: UsageWindow | undefined, format: (iso: string) => string = localTime): string {
  if (w?.usedPct !== null && w?.usedPct !== undefined) return `${Math.round(w.usedPct)}% used`;
  return w?.unknownSince ? `unknown since ${format(w.unknownSince)}` : "unknown";
}

/** The short form for the header chip: "42%", or "–" when unknown. */
export function usageShort(w: UsageWindow | undefined): string {
  return w?.usedPct !== null && w?.usedPct !== undefined ? `${Math.round(w.usedPct)}%` : "–";
}

/** USD for a cost; "unknown" when it is null (a model with no price): never "$0.00" for what is not known. */
export function costText(usd: number | null): string {
  if (usd === null) return "unknown";
  return `$${usd.toFixed(usd !== 0 && Math.abs(usd) < 0.01 ? 4 : 2)}`;
}

/** A ratio (0.25) as a percentage ("25%"); "unknown" when it is null. */
export function ratioText(ratio: number | null): string {
  return ratio === null ? "unknown" : `${Math.round(ratio * 1000) / 10}%`;
}

/** A value already in percent ("40%"); "unknown" when it is null. */
export function pctText(pct: number | null): string {
  return pct === null ? "unknown" : `${Math.round(pct * 10) / 10}%`;
}

/** A duration like "6.0 h" or "45 min"; "unknown" when it is null. */
export function durationText(ms: number | null): string {
  if (ms === null) return "unknown";
  if (ms < 3_600_000) return `${Math.round(ms / 60_000)} min`;
  if (ms < 86_400_000) return `${(ms / 3_600_000).toFixed(1)} h`;
  return `${(ms / 86_400_000).toFixed(1)} d`;
}

/** A forecast time on this device's clock; "unknown" when there is none. */
export function whenText(iso: string | null, format: (iso: string) => string = localTime): string {
  return iso === null ? "unknown" : format(iso);
}

export const RANGE_LABEL: Record<UsageRange, string> = { "24h": "24 h", "7d": "7 d", "30d": "30 d" };

/** The period to show: the stored one when the API knows it, else the default (7 d). */
export function parseRange(value: unknown): UsageRange {
  const found = UsageRange.safeParse(value);
  return found.success ? found.data : DEFAULT_USAGE_RANGE;
}

/** What a card cost so far per phase, one line each, with the cost as the API gives it. */
export function cardCostLines(cost: CardCost | undefined): string[] {
  if (!cost) return ["unknown"];
  if (cost.phases.length === 0) return ["no model call yet"];
  return cost.phases.map((p) => `${p.phase}: ${costText(p.costUsd)}`);
}

/** A duration for the time screens: "no data" when there is none, never "0 min" for what has no sample. */
export function timeText(ms: number | null): string {
  return ms === null ? "no data" : durationText(ms);
}

/** A share (0.25) as "25%"; "no data" when it is null. */
export function shareText(share: number | null): string {
  return share === null ? "no data" : `${Math.round(share * 1000) / 10}%`;
}

export interface CardTimeRow {
  key: string;
  card: string;
  type: string;
  working: string;
  waiting: string;
  total: string;
  share: string;
  running: boolean;
}

/** Cards by total time, the longest first (ties by card), with the API's values formatted. */
export function cardTimeRows(cards: readonly UsageCardTime[]): CardTimeRow[] {
  return [...cards]
    .sort((a, b) => b.totalMs - a.totalMs || `${a.project}/${a.card}`.localeCompare(`${b.project}/${b.card}`))
    .map((c) => ({
      key: `${c.project}/${c.card}`,
      card: `${c.project} ${c.card}`,
      type: c.type,
      working: durationText(c.workingMs),
      waiting: durationText(c.waitingMs),
      total: durationText(c.totalMs),
      share: shareText(c.waitingShare),
      running: c.running,
    }));
}

export interface PhaseMedianRow {
  key: string;
  type: string;
  phase: string;
  median: string;
  n: number;
  backfilled: string;
}

/** Median time per phase and card type, by type then phase; a phase with no finished sample shows "no data". */
export function phaseMedianRows(medians: readonly UsagePhaseMedian[]): PhaseMedianRow[] {
  return [...medians]
    .sort((a, b) => a.type.localeCompare(b.type) || a.phase.localeCompare(b.phase))
    .map((m) => ({
      key: `${m.type}/${m.phase}`,
      type: m.type,
      phase: m.phase,
      median: timeText(m.medianMs),
      n: m.n,
      backfilled: m.n === 0 ? "no data" : `${m.backfilled} of ${m.n}`,
    }));
}
