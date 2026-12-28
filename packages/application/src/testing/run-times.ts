import { MS_PER_MINUTE, NO_USAGE, type RunUsage } from "@boros/kernel";
import type { RunTimes } from "../agent/run-times.ts";
import type { StoredEvent } from "../ports.ts";
import { MemoryStore } from "./memory-store.ts";
import { historyOfBodies, parked, planned } from "./stored.ts";

export const NO_RUN_IN_THE_LOG: RunTimes = {
  limitMs: 30 * MS_PER_MINUTE,
  runs: 0,
  medianMs: undefined,
  runsHeldAgainstLimit: 0,
  runsPastLimit: 0,
};

const FIT_ONE_RUN =
  "Make each step fit one run with room to spare, counting the time of the tests that the run has to do and not only of the writing. Work that would not fit one run is one more reason to split a step, besides a later part that needs an earlier part finished first.";

export function toldOfOneRun(limit: string, ...measured: readonly string[]): string {
  return [
    `One run carries out one step, and is stopped when it passes its time limit of ${limit}.`,
    ...measured,
    FIT_ONE_RUN,
  ].join("\n");
}

const route = { runtime: "fake" };

export function endOfRun(type: string, usage: Partial<RunUsage> = {}) {
  return {
    type,
    step: 0,
    attempt: 1,
    usage: { ...NO_USAGE, turns: 3, ...usage },
    ...(type === "RunSucceeded" ? { summary: "Done." } : { why: "It ended." }),
    ...(type === "RunPastLimit" ? { timeWentTo: "model" } : {}),
    ...(type === "RunPostponed" ? { ...route, until: 1 } : {}),
  };
}

export function streamWhoseRunEnded(name: string, endedAt: number, end: unknown): StoredEvent[] {
  return historyOfBodies(name, [
    [endedAt, planned()],
    [endedAt, { type: "RunStarted", step: 0, attempt: 1, route }],
    [endedAt, end],
    [endedAt, parked("The feature was dropped.", "cancelled")],
  ]);
}

export async function storeWith(...histories: readonly (readonly StoredEvent[])[]): Promise<MemoryStore> {
  const store = new MemoryStore();
  await store.transaction((tx) => tx.append(histories.flat()));
  return store;
}
