import type { Clock, Quotas, QuotaWindow, RuntimeQuota } from "@boros/application";
import { MS_PER_SECOND } from "@boros/kernel";
import { RUNTIMES, type Runtimes } from "../installation/runtimes.ts";

/**
 * For how long the quota of a runtime is answered from its last reading. A reading starts the
 * program of the vendor, and a screen that shows the quota may ask for it every few seconds.
 */
export const QUOTA_FRESH_MS = 30 * MS_PER_SECOND;

function windowShown(runtime: string, window: QuotaWindow): string {
  const used = window.usedPercent === undefined ? "use not known" : `${Math.round(window.usedPercent)}% used`;
  const resets = window.resetsAt === undefined ? "" : `, resets ${new Date(window.resetsAt).toISOString()}`;
  return `${runtime}  ${window.name}  ${used}${resets}`;
}

/** The quotas of the runtimes of boros, each read by what its runtime brings for that, without spending any of it. */
export function quotasFrom(runtimes: Runtimes = RUNTIMES): Quotas {
  return {
    read: async (runtime) => {
      const reader = await runtimes[runtime]?.quota?.();
      return reader ? (await reader.read()).windows : undefined;
    },
  };
}

/**
 * Quotas that are read at most once in a while: asked again sooner, a runtime answers what its
 * last reading said, and whoever asks while it is being read waits for that same reading. A
 * reading that failed is not kept, so the next one that is asked is tried.
 */
export function keptFor(quotas: Quotas, clock: Clock, freshMs: number = QUOTA_FRESH_MS): Quotas {
  const kept = new Map<string, { readonly at: number; readonly reading: ReturnType<Quotas["read"]> }>();
  return {
    read: (runtime) => {
      const last = kept.get(runtime);
      if (last && clock.now() - last.at < freshMs) return last.reading;
      const reading = quotas.read(runtime);
      kept.set(runtime, { at: clock.now(), reading });
      reading.catch(() => kept.delete(runtime));
      return reading;
    },
  };
}

function linesOf(quota: RuntimeQuota): string[] {
  const { runtime } = quota;
  if (quota.kind === "unreadable") return [`${runtime}  has no quota that boros can read`];
  if (quota.kind === "failed") return [`${runtime}  has a quota that could not be read this time`];
  if (quota.windows.length === 0) return [`${runtime}  has no limits by plan`];
  return quota.windows.map((window) => windowShown(runtime, window));
}

/** The quota of the runtimes as `boros quota` says it: one line per window of each. */
export function quotaLines(found: readonly RuntimeQuota[]): string[] {
  return found.flatMap(linesOf);
}
