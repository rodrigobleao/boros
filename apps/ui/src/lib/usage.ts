import type { UsageWindow } from "@boros/shared";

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
