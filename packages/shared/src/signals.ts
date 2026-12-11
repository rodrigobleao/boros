import type { LoggedEvent } from "./events";

/** How bad a signal is: `info` boros handled it, `warning` it may need a hand, `critical` it holds work. */
export const SIGNAL_SEVERITIES = ["info", "warning", "critical"] as const;
export type SignalSeverity = (typeof SIGNAL_SEVERITIES)[number];

/** What a signal was read from: the events by `seq`, and facts (ids, counts, states; never free text from the user). */
export interface SignalEvidence {
  events: number[];
  facts: Record<string, string | number | boolean | null>;
}

/** What every detector reads on a tick: the clock and the event log's recent window, oldest first. */
export interface DetectorInput {
  now: Date;
  events: readonly LoggedEvent[];
}

/**
 * A system-level condition a detector saw (HEART-129). `key` deduplicates it: the same key seen on later ticks is the
 * same signal, never a new one. Once a tick no longer detects it, it stays open until `quiet` says the condition is
 * over, so a condition that flickers around its threshold is one signal.
 */
export interface Signal<I extends DetectorInput = DetectorInput> {
  detector: string;
  key: string;
  /** The project's slug; "" for boros as a whole. */
  project: string;
  card: string | null;
  severity: SignalSeverity;
  /** One line, for logs and the head. */
  summary: string;
  evidence: SignalEvidence;
  /** Whether the condition is over, asked on each tick that no longer detects it. */
  quiet: (input: I) => boolean;
}

/** A signal as the registry keeps it while it is open. */
export type OpenSignal = Omit<Signal, "quiet"> & { openedAt: string; seenAt: string };

/**
 * One check of the system's health, run by the registry on every tick. It reads its input only: it never calls a model
 * or the network.
 */
export interface Detector<I extends DetectorInput = DetectorInput> {
  name: string;
  detect: (input: I) => Signal<I>[];
}
