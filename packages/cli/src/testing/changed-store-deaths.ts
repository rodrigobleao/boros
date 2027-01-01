import { expect } from "vitest";
import {
  ASKED_BEFORE,
  askFor,
  hasStoreGivenUp,
  openChangedStore,
  PREVIOUS_SERVES,
  PREVIOUS_VERSION,
} from "./changed-store.ts";
import type { DeathAtDiskCall } from "./dies-at-disk-call.ts";
import { startAgainAsLaunchdUntil } from "./launched-trial.ts";
import { openTrialBench } from "./trial-bench.ts";

const FAILS = { serve: 'console.error("no such module"); process.exitCode = 4;' };
const LIMITS = { proveWithinMinutes: 1, maxEndsBeforeProof: 0 };
const KILLED = "SIGKILL";

export const CALLS_OF_GOING_BACK = 37;
export const CALLS_OF_FIRST_HALF = 19;

export type DeathOfService = readonly [
  deathOfGroup: DeathAtDiskCall,
  firstEnd: string | number,
  timesTold: number,
];

export function deathsBeforeCalls(first: number, last: number): DeathOfService[] {
  return Array.from({ length: last - first + 1 }, (_, place) => [`before any ${first + place}`, KILLED, 1]);
}

export async function expectPreviousVersionAtWorkAfter(
  deathOfGroup: DeathAtDiskCall,
  firstEnd: string | number,
  timesTold: number,
): Promise<void> {
  const bench = await openTrialBench({ previous: PREVIOUS_VERSION, taken: FAILS }, LIMITS);
  try {
    await askFor(ASKED_BEFORE, bench.openStore());
    openChangedStore(bench).close();

    const starts = await startAgainAsLaunchdUntil(bench, PREVIOUS_SERVES, (startsBefore) =>
      startsBefore === 0 ? { deathOfGroup } : {},
    );

    expect(starts.ends.at(0)).toBe(firstEnd);
    expect(starts.ends.at(-1)).toBe(0);
    expect(starts.output).toBe(`streams: ${ASKED_BEFORE}\n${PREVIOUS_SERVES}\n`);
    expect(starts.errors.split(`${bench.left.slice(0, 10)} runs again\n`)).toHaveLength(timesTold + 1);
    expect(starts.errors.split("What became of its store:\n  The store of that version")).toHaveLength(
      timesTold + 1,
    );
    expect(bench.commits()).toEqual({ runtime: bench.left, previous: undefined, discarded: bench.taken });
    expect(bench.trial()).toBeUndefined();
    expect(hasStoreGivenUp(bench)).toBe(true);
    const refusals = (await bench.records()).filter(({ kind }) => kind === "updateRefused");
    expect(refusals).toMatchObject([{ stage: "trial", tried: bench.taken, running: bench.left }]);
  } finally {
    bench.remove();
  }
}
