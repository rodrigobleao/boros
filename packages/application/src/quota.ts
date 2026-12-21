import type { Instant } from "@boros/kernel";

/**
 * How much of a limit of a runtime is used, in the shape that every vendor is turned into. A vendor
 * may have one window or several: none is assumed here.
 */
export type QuotaWindow = {
  /** What the vendor calls the window, in words a person recognizes. */
  readonly name: string;
  /** How much of the window is used, from 0 to 100. Nothing when the vendor does not say. */
  readonly usedPercent: number | undefined;
  /** When the window starts again. Nothing when the vendor does not say. */
  readonly resetsAt: Instant | undefined;
};

/** The windows of a runtime. Empty when its account has no limits by plan, as with a key paid by use. */
export type QuotaReading = {
  readonly windows: readonly QuotaWindow[];
};

/** Something that reads the quota of a runtime without spending any of it. */
export interface QuotaReader {
  read(): Promise<QuotaReading>;
}
