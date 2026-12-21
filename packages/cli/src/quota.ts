import type { QuotaReader, QuotaReading } from "@boros/application";

/** How to read the quota of each runtime that has limits by plan. Loaded only when asked for. */
const READERS: Readonly<Record<string, () => Promise<QuotaReader>>> = {
  claude: async () => new (await import("@boros/runtime-claude")).ClaudeQuota(),
};

function windowShown(runtime: string, window: QuotaReading["windows"][number]): string {
  const used = window.usedPercent === undefined ? "use not known" : `${Math.round(window.usedPercent)}% used`;
  const resets = window.resetsAt === undefined ? "" : `, resets ${new Date(window.resetsAt).toISOString()}`;
  return `${runtime}  ${window.name}  ${used}${resets}`;
}

/** The quota of a runtime, one line per window, read without spending any of it. */
export async function quotaLines(runtime: string): Promise<string[]> {
  const reader = await READERS[runtime]?.();
  if (!reader) return [`${runtime}  has no quota that boros can read`];
  const { windows } = await reader.read();
  if (windows.length === 0) return [`${runtime}  has no limits by plan`];
  return windows.map((window) => windowShown(runtime, window));
}
