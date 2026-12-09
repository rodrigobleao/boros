import { type CardCost, DEFAULT_USAGE_RANGE, UsageRange, type UsageWindow } from "@boros/shared";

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
