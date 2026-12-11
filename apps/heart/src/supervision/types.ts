import type { AttemptState, LadderStep, Settings } from "@boros/shared";

export type SupervisionSettings = Settings["supervision"];

/**
 * What the agent of an attempt says it is doing. A tool's process is identified by its pid and its start time: a pid
 * alone may be reused by another process once the tool ended.
 */
export type Activity =
  | { kind: "working" }
  | { kind: "model" }
  | { kind: "quota" }
  | { kind: "network" }
  | { kind: "user" }
  | { kind: "tool"; pid: number };

/** One process as the process table shows it: its start time tells a reused pid apart. */
export interface ProcessInfo {
  pid: number;
  /** When the process started (any stable unit: the table's own clock); never compared with the supervisor's clock. */
  startedAt: number;
  /** CPU time the process used so far, in milliseconds. */
  cpuMs: number;
}

/** The machine's processes, injected so tests use a fake table. */
export interface ProcessTable {
  /** The process that has this pid now, or null when none has. */
  read(pid: number): ProcessInfo | null;
}

/** What a sample of an attempt found. */
export interface Observation {
  state: AttemptState;
  /** The tool's process is gone, or its pid now belongs to another process. */
  lost: boolean;
  /** The attempt worked longer than the cap since it started or since its last wrap-up. */
  overCap: boolean;
  /** Last time the attempt made progress (an event, tool CPU or output, or the end of a wait), ms. */
  progressAt: number;
  /** Active time (waits excluded) counted toward the cap, ms. */
  activeMs: number;
  at: number;
}

/** One ladder step taken on an attempt. */
export interface StepRecord {
  attempt: string;
  step: LadderStep;
  state: AttemptState;
  reason: string;
  /** Epoch ms. */
  at: number;
}

/** What the ladder decided for one sample: a step to take, or nothing. */
export type Decision = { step: LadderStep; reason: string } | { step: null };
