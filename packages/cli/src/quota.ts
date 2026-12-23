import type { QuotaWindow } from "@boros/runtime-claude";
import { RUNTIMES, type Runtimes } from "./runtimes.ts";

function windowShown(runtime: string, window: QuotaWindow): string {
  const used = window.usedPercent === undefined ? "use not known" : `${Math.round(window.usedPercent)}% used`;
  const resets = window.resetsAt === undefined ? "" : `, resets ${new Date(window.resetsAt).toISOString()}`;
  return `${runtime}  ${window.name}  ${used}${resets}`;
}

/** The quota of a runtime, one line per window, read without spending any of it. */
export async function quotaLines(runtime: string, runtimes: Runtimes = RUNTIMES): Promise<string[]> {
  const reader = await runtimes[runtime]?.quota?.();
  if (!reader) return [`${runtime}  has no quota that boros can read`];
  const { windows } = await reader.read();
  if (windows.length === 0) return [`${runtime}  has no limits by plan`];
  return windows.map((window) => windowShown(runtime, window));
}
