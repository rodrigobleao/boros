import type { FeastUpdate } from "@boros/shared";

/** A time of day on this device's clock, HH:MM. */
export function clockTime(iso: string): string {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/**
 * The line the board shows for a self-update of boros waiting to apply (FIX-75), or null when none is due. Batched
 * merges say when they apply; a drain says when the cards still running are checkpointed.
 */
export function updateLine(update: FeastUpdate | null | undefined): string | null {
  if (!update) return null;
  const at = clockTime(update.applyAt);
  if (update.state === "batched")
    return `update batched: applies at ${at} (${update.merges} merge${update.merges === 1 ? "" : "s"})`;
  return `boros is updating itself: new cards wait, except small ones that end before ${at}`;
}
