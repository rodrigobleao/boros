import { existsSync, renameSync, rmSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import type { DeathAtDiskCall } from "../testing/dies-at-disk-call.ts";
import { REAL_JUDGE, startAgainAsLaunchdUntil } from "../testing/launched-trial.ts";
import { openTrialBench, SERVES_UNTIL_TOLD, type StandIn, type TrialBench } from "../testing/trial-bench.ts";

vi.setConfig({ testTimeout: 120_000, maxConcurrency: 3 });

const PREVIOUS_SERVES = "the previous version serves";
const PREVIOUS: StandIn = { serve: `console.log("${PREVIOUS_SERVES}");`, judge: REAL_JUDGE };
const BROKEN = 'throw new Error("this version cannot even start");';
const FAILS: StandIn = { serve: 'console.log("tried"); console.error("no such module"); process.exit(4);' };

async function withTrial(
  taken: StandIn,
  maxEndsBeforeProof: number,
  look: (bench: TrialBench) => Promise<void>,
): Promise<void> {
  const limits = { proveWithinMinutes: 1, maxEndsBeforeProof };
  const bench = await openTrialBench({ previous: PREVIOUS, taken }, limits);
  try {
    await look(bench);
  } finally {
    bench.remove();
  }
}

function timesSaid(errors: string, sentence: string): number {
  return errors.split(sentence).length - 1;
}

function sentenceOfWayBack({ taken, left }: TrialBench): string {
  return `boros: commit ${taken.slice(0, 10)} was taken and did not prove itself, and ${left.slice(0, 10)} runs again\nWhat was wrong with it:\n`;
}

async function expectPreviousVersionBack(bench: TrialBench, errors: string): Promise<void> {
  expect(timesSaid(errors, sentenceOfWayBack(bench))).toBe(1);
  expect(bench.commits()).toEqual({ runtime: bench.left, previous: undefined, discarded: bench.taken });
  expect(bench.trial()).toBeUndefined();
  const refusals = (await bench.records()).filter(({ kind }) => kind === "updateRefused");
  expect(refusals).toMatchObject([{ stage: "trial", tried: bench.taken, running: bench.left }]);
}

describe.concurrent("the service, started again each time it ends", () => {
  it("goes back from a version whose start fails, which could not judge itself", () =>
    withTrial({ ...FAILS, judge: BROKEN, doctor: BROKEN }, 1, async (bench) => {
      const { ends, output, errors } = await startAgainAsLaunchdUntil(bench, PREVIOUS_SERVES);

      expect(ends).toEqual([4, 4, 0]);
      expect(output).toBe(`tried\ntried\n${PREVIOUS_SERVES}\n`);
      expect(errors).toContain("It was started 2 times and did not prove itself");
      await expectPreviousVersionBack(bench, errors);
    }));

  it("goes back from a version that serves and never answers", () =>
    withTrial({ serve: SERVES_UNTIL_TOLD, judge: BROKEN }, 0, async (bench) => {
      const { ends, output, errors } = await startAgainAsLaunchdUntil(bench, PREVIOUS_SERVES, () => ({
        hurried: true,
      }));

      expect(ends).toHaveLength(2);
      expect(output.endsWith(`${PREVIOUS_SERVES}\n`)).toBe(true);
      expect(errors).toContain("It did not prove itself in 1 minute.");
      expect(errors).toContain("Its API did not answer at http://127.0.0.1:1/healthz");
      await expectPreviousVersionBack(bench, errors);
    }));

  it("goes back from a version that ends again and again, once it ended more times than it may", () =>
    withTrial({ serve: 'console.log("served for a while");', judge: BROKEN }, 2, async (bench) => {
      const { ends, output, errors } = await startAgainAsLaunchdUntil(bench, PREVIOUS_SERVES);

      expect(ends).toEqual([0, 0, 0, 0]);
      expect(output).toBe(`${"served for a while\n".repeat(3)}${PREVIOUS_SERVES}\n`);
      expect(errors).toContain("It was started 3 times and did not prove itself");
      await expectPreviousVersionBack(bench, errors);
    }));
});

describe.concurrent("the service, killed in the middle of a move", () => {
  it.each<[string, readonly DeathAtDiskCall[], (number | string)[], number]>([
    ["before the two renames of going back", ["before 4"], ["SIGKILL", 0], 0],
    ["between the two renames of going back", ["after 4"], ["SIGKILL", 0], 1],
    [
      "between them, and again once the launcher put the previous version in place",
      ["after 4", "after 1"],
      ["SIGKILL", "SIGKILL", 0],
      0,
    ],
    ["after the two renames of going back", ["after 5"], ["SIGKILL", 0], 0],
  ])(
    "%s, has the next start serve the previous version and tell the owner once",
    async (_when, deaths, ends, timesPutInPlace) =>
      withTrial({ ...FAILS, judge: BROKEN }, 0, async (bench) => {
        const starts = await startAgainAsLaunchdUntil(bench, PREVIOUS_SERVES, (startsBefore) => {
          const deathOfGroup = deaths[startsBefore];
          return deathOfGroup === undefined ? {} : { deathOfGroup };
        });

        expect(starts.ends).toEqual(ends);
        expect(starts.output).toBe(`tried\n${PREVIOUS_SERVES}\n`);
        expect(timesSaid(starts.errors, "was put in its place")).toBe(timesPutInPlace);
        await expectPreviousVersionBack(bench, starts.errors);
      }),
  );

  it("between the renames of a taking, serves the version that ran, with no trial and no refusal", () =>
    withTrial(FAILS, 0, async (bench) => {
      renameSync(bench.folder, `${bench.folder}.next`);

      const { ends, output, errors } = await startAgainAsLaunchdUntil(bench, PREVIOUS_SERVES);

      expect({ ends, output }).toEqual({ ends: [0], output: `${PREVIOUS_SERVES}\n` });
      expect(errors).toBe(
        `boros: ${bench.folder} was not there, as when boros is killed between two renames, so the previous version, ${bench.previous}, was put in its place\n`,
      );
      expect(bench.commits()).toMatchObject({ runtime: bench.left, previous: undefined });
      expect(bench.trial()).toBeUndefined();
      expect((await bench.records()).map(({ kind }) => kind)).toEqual(["runtimeMoved"]);
    }));
});

describe.concurrent("the service, with a version that does not work and no previous version", () => {
  it("moves nothing, and has the judge of that version tell it once", () =>
    withTrial({ ...FAILS, judge: REAL_JUDGE }, 0, async (bench) => {
      rmSync(bench.previous, { recursive: true });

      const { ends, errors } = await startAgainAsLaunchdUntil(bench, "never said");

      expect(ends).toEqual([4, 4, 4, 4]);
      const kept = `boros: commit ${bench.taken.slice(0, 10)} was taken and did not prove itself, and it stays the version that runs, since the previous one could not be put back: `;
      expect(timesSaid(errors, kept)).toBe(1);
      expect(errors).toContain(`${bench.previous}, where there is no commit that git can read now`);
      expect(bench.commits()).toEqual({ runtime: bench.taken, previous: undefined, discarded: undefined });
      expect(bench.trial()).toBeUndefined();
    }));

  it("moves nothing, and tells it once, when that version cannot judge either", () =>
    withTrial({ ...FAILS, judge: BROKEN }, 0, async (bench) => {
      rmSync(bench.previous, { recursive: true });

      const { ends, output, errors } = await startAgainAsLaunchdUntil(bench, "never said");

      expect(ends).toEqual([4, 4, 4, 4]);
      expect(output).toBe("tried\n".repeat(4));
      expect(timesSaid(errors, `the previous version, ${bench.previous}, is missing`)).toBe(1);
      expect(timesSaid(errors, "nothing goes back by itself")).toBe(1);
      expect(bench.commits()).toEqual({ runtime: bench.taken, previous: undefined, discarded: undefined });
      expect(existsSync(bench.previous)).toBe(false);
    }));
});
