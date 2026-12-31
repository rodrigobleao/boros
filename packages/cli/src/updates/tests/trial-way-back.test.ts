import { chmodSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { InstantSchema } from "@boros/kernel";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { waitOnTheClockUntil } from "../../testing/clock-wait.ts";
import { type JudgeBench, prepareJudgeOf } from "../../testing/judge-bench.ts";
import { openTrialBench, SERVES_UNTIL_TOLD, type TrialBench } from "../../testing/trial-bench.ts";
import { findStandingOfVersion } from "../standing-of-version.ts";
import { readUnprovenVersion } from "../unproven-version.ts";
import { replaceTrialOfUpdate } from "../update-trial.ts";

const MINUTES_OF_TRIAL_MS = 7 * 60_000;
const FAILED = { exitCode: 1, how: "it ended with exit code 1", lastPrinted: "no such module" };

let bench: TrialBench;
let judging: JudgeBench;
beforeEach(async () => {
  bench = await openTrialBench();
  prepareToFail();
});
afterEach(() => {
  chmodSync(bench.root, 0o700);
  bench.remove();
});

function prepareToFail(): void {
  judging = prepareJudgeOf(bench);
  judging.wrong.pass = "No pass.";
}

function shortOf(commit: string): string {
  return commit.slice(0, 10);
}

describe("a start that finds a verdict", () => {
  const WHY = "It did not prove itself in 7 minutes.\nNo pass.";

  function putBackByTheOneBefore(): void {
    renameSync(bench.folder, bench.discarded);
    renameSync(bench.previous, bench.folder);
  }

  it.each<[string, () => void, string[]]>([
    ["finishes going back", () => {}, ["went back", "started"]],
    [
      "only tells and closes when the previous version is in place already",
      putBackByTheOneBefore,
      ["started"],
    ],
  ])("%s, and serves the version that is there without a judgement", async (_what, prepare, calls) => {
    const trial = bench.trial();
    if (trial === undefined) throw new Error("The bench opened no trial.");
    replaceTrialOfUpdate(bench.dataDir, { ...trial, timesStarted: 2, givenUp: { why: WHY } });
    prepare();

    const running = judging.judge();
    await waitOnTheClockUntil(() => judging.startsCounted.length === 1);
    judging.end({ ...FAILED, exitCode: 6 });

    expect(await running).toBe(6);
    expect(judging.told).toEqual([
      [
        `boros: commit ${shortOf(bench.taken)} was taken and did not prove itself, and ${shortOf(bench.left)} runs again`,
        "What was wrong with it:",
        "  It did not prove itself in 7 minutes.",
        "  No pass.",
      ].join("\n"),
    ]);
    expect(judging.calls).toEqual(calls);
    expect(judging.looked).toEqual([]);
    expect(bench.trial()).toBeUndefined();
    expect(bench.commits()).toEqual({ runtime: bench.left, previous: undefined, discarded: bench.taken });
    expect(readUnprovenVersion(bench.dataDir)).toEqual({ kind: "none" });
  });
});

describe("a version given up when nothing can move", () => {
  const spoilings: [string, () => Promise<void> | void, () => string][] = [
    [
      "the previous version is gone",
      () => rmSync(bench.previous, { recursive: true }),
      () =>
        `the last recorded move kept commit ${shortOf(bench.left)} in ${bench.previous}, where there is no commit that git can read now`,
    ],
    [
      "the doctor of the previous version refuses the store as the new one left it",
      async () => {
        bench.remove();
        const wrong = { name: "database", status: "wrong", seen: "A newer boros made it." };
        const doctor = `console.log(${JSON.stringify(JSON.stringify({ findings: [wrong] }))}); process.exitCode = 1;`;
        bench = await openTrialBench({ previous: { serve: SERVES_UNTIL_TOLD, doctor } });
        prepareToFail();
      },
      () =>
        `the doctor of the previous version, commit ${shortOf(bench.left)} in ${bench.previous}, did not say that it can work here:\n  database: A newer boros made it.`,
    ],
    [
      "a rename fails",
      () => chmodSync(bench.root, 0o500),
      () =>
        `EACCES: permission denied, rename '${bench.folder}' -> '${bench.discarded}'; once that is mended, put-back can be asked again`,
    ],
  ];

  it.each(spoilings)(
    "stays the one that runs when %s, and both reasons are told once",
    async (_what, spoil, whyNothingMoved) => {
      await spoil();
      const versions = bench.commits();
      const running = judging.judge();
      await waitOnTheClockUntil(() => judging.told.length === 1);

      expect(judging.calls).toEqual(["started", "went back"]);
      judging.end({ ...FAILED, exitCode: 4 });
      expect(await running).toBe(4);
      expect(judging.told).toEqual([
        [
          `boros: commit ${shortOf(bench.taken)} was taken and did not prove itself, and it stays the version that runs, since the previous one could not be put back: ${whyNothingMoved()}`,
          "What was wrong with it:",
          "  It did not prove itself in 7 minutes.",
          "  No pass.",
        ].join("\n"),
      ]);
      expect(bench.trial()).toBeUndefined();
      expect(bench.commits()).toEqual(versions);
    },
  );

  it.each(spoilings)(
    "is kept as one that did not prove itself when %s, and the next start neither judges nor goes back",
    async (_what, spoil, whyNothingMoved) => {
      await spoil();
      const startedAt = judging.clock.now();
      const running = judging.judge();
      await waitOnTheClockUntil(() => judging.told.length === 1);
      judging.end(FAILED);
      await running;

      const standing = {
        kind: "unprovenAndStays",
        unproven: {
          commit: bench.taken,
          why: "It did not prove itself in 7 minutes.\nNo pass.",
          whyNotPutBack: whyNothingMoved(),
          since: InstantSchema.parse(startedAt + MINUTES_OF_TRIAL_MS),
        },
      };
      expect(findStandingOfVersion(bench.taken, bench.dataDir)).toEqual(standing);

      const looked = judging.looked.length;
      const again = judging.judge();
      await waitOnTheClockUntil(() => judging.startsCounted.length === 2);
      judging.end(FAILED);
      await again;

      expect(judging.calls).toEqual(["started", "went back", "started"]);
      expect(judging.looked).toHaveLength(looked);
      expect(judging.told).toHaveLength(1);
      expect(findStandingOfVersion(bench.taken, bench.dataDir)).toEqual(standing);
    },
  );

  it("has its trial closed also when that cannot be kept, and the owner is told all of it", async () => {
    rmSync(bench.previous, { recursive: true });
    mkdirSync(join(bench.dataDir, "unproven-version.json"));
    const running = judging.judge();
    await waitOnTheClockUntil(() => judging.told.length === 1);

    expect(bench.trial()).toBeUndefined();
    expect(judging.calls).toEqual(["started", "went back"]);
    const [first = "", ...others] = judging.told.join("").split("\n");
    expect(first).toMatch(
      /^boros: commit .* could not be put back: .* can read now; that it did not prove itself could not be kept in the data folder: EISDIR/,
    );
    expect(others).toEqual([
      "What was wrong with it:",
      "  It did not prove itself in 7 minutes.",
      "  No pass.",
    ]);
    judging.end(FAILED);
    expect(await running).toBe(1);
  });
});

describe("a version given up for the previous one", () => {
  it("is ended before its trial is closed, so that it never works on what goes back", async () => {
    const ended = Promise.withResolvers<typeof FAILED>();
    const verdictsOnceTold: unknown[] = [];

    await judging.judge({
      startServe: () => ({
        pid: 4_000_001,
        ended: ended.promise,
        tellToEnd: () => {},
        endInTime: () => {
          setImmediate(() => {
            verdictsOnceTold.push(bench.trial()?.givenUp);
            ended.resolve(FAILED);
          });
        },
      }),
    });

    expect(verdictsOnceTold).toEqual([{ why: "It did not prove itself in 7 minutes.\nNo pass." }]);
    expect(bench.trial()).toBeUndefined();
    expect(judging.told).toHaveLength(1);
  });
});
