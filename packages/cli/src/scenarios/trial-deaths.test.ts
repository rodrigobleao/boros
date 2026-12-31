import { rmSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import type { DeathAtDiskCall } from "../testing/dies-at-disk-call.ts";
import { startEntryOnTrial } from "../testing/entry-on-trial.ts";
import { openTrialBench, type TrialBench } from "../testing/trial-bench.ts";
import { readUnprovenVersion } from "../updates/unproven-version.ts";

vi.setConfig({ testTimeout: 60_000, maxConcurrency: 3 });

const FAILS = { serve: 'console.error("no such module"); process.exitCode = 1;' };
const SERVES_AND_ENDS = { serve: 'console.log("the previous version serves");' };
const MOST_STARTS = 4;

const LIMITS = { proveWithinMinutes: 1, maxEndsBeforeProof: 0 };

type StartsOfService = {
  readonly ends: (number | string)[];
  readonly output: string;
  readonly errors: string;
};

async function startUntilPreviousServes(bench: TrialBench, death: DeathAtDiskCall): Promise<StartsOfService> {
  const ends: (number | string)[] = [];
  let output = "";
  let errors = "";
  while (ends.length < MOST_STARTS && !output.includes("the previous version serves")) {
    const start = startEntryOnTrial(bench, ends.length === 0 ? { death } : {});
    ends.push(await start.ended);
    output += start.printed.output;
    errors += start.printed.errorOutput;
  }
  return { ends, output, errors };
}

describe("a program that judges a version that nothing can replace", () => {
  it("leaves the verdict beside the mark when it is killed between the two", async () => {
    const bench = await openTrialBench({ taken: FAILS }, LIMITS);
    try {
      rmSync(bench.previous, { recursive: true });
      const { ended } = startEntryOnTrial(bench, { death: "after 4" });

      expect(await ended).toBe("SIGKILL");
      expect(bench.trial()?.givenUp?.why).toContain("It was started 1 time and did not prove itself");
      expect(readUnprovenVersion(bench.dataDir)).toMatchObject({
        kind: "kept",
        unproven: { commit: bench.taken },
      });
    } finally {
      bench.remove();
    }
  });
});

describe("a program that judges a version and is killed as it goes back", () => {
  it.concurrent.each<[string, DeathAtDiskCall, (number | string)[], number]>([
    ["once the start is counted", "after 1", ["SIGKILL", 1, 0], 1],
    ["once it kept how the version ended", "after 2", ["SIGKILL", 1, 0], 1],
    ["once the verdict is written", "after 3", ["SIGKILL", 0], 1],
    ["once the refusal is recorded, before the first rename", "before 4", ["SIGKILL", 0], 1],
    ["between the two renames", "after 4", ["SIGKILL", 0], 1],
    ["once the previous version is in place", "after 5", ["SIGKILL", 0], 1],
    ["once the trial is closed, and only the summary tells", "after 6", ["SIGKILL", 0], 0],
    ["never, after the six calls it makes", "before 7", [1, 0], 1],
  ])("%s, has the next start finish it", async (_when, death, ends, timesTold) => {
    const bench = await openTrialBench({ previous: SERVES_AND_ENDS, taken: FAILS }, LIMITS);
    try {
      const starts = await startUntilPreviousServes(bench, death);

      expect(starts.ends).toEqual(ends);
      expect(
        starts.errors.split(`did not prove itself, and ${bench.left.slice(0, 10)} runs again`),
      ).toHaveLength(timesTold + 1);
      expect(starts.output).toBe("the previous version serves\n");
      expect(bench.commits()).toEqual({ runtime: bench.left, previous: undefined, discarded: bench.taken });
      expect(bench.trial()).toBeUndefined();
      const refusals = (await bench.records()).filter(({ kind }) => kind === "updateRefused");
      expect(refusals).toMatchObject([{ stage: "trial", tried: bench.taken, running: bench.left }]);
    } finally {
      bench.remove();
    }
  });
});
