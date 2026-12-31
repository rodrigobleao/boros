import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CommitIdSchema } from "@boros/kernel";
import { SCHEMA_VERSION } from "@boros/store-sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { waitOnTheClockUntil } from "../../testing/clock-wait.ts";
import { type JudgeBench, prepareJudgeOf } from "../../testing/judge-bench.ts";
import { openTrialBench, type TrialBench } from "../../testing/trial-bench.ts";
import { closeTrialOfUpdate, openTrialOfUpdate, replaceTrialOfUpdate } from "../update-trial.ts";

const FAILED = { exitCode: 1, how: "it ended with exit code 1", lastPrinted: "no such module" };
const NOT_REMOVED =
  /^boros: the version that starts is not judged: EACCES[^;]*; its trial could not be removed, so the version is ended for the service to start it again: EACCES[^;]*$/;
const NEWER = CommitIdSchema.parse("c".repeat(40));

let bench: TrialBench;
let judging: JudgeBench;
let file: string;
beforeEach(async () => {
  bench = await openTrialBench();
  file = join(bench.dataDir, "update-trial.json");
  judging = prepareJudgeOf(bench);
  judging.wrong.pass = "No pass.";
  judging.onWait = () => judging.end(FAILED);
});
afterEach(() => {
  chmodSync(bench.dataDir, 0o700);
  bench.remove();
});

function shortOf(commit: string): string {
  return commit.slice(0, 10);
}

function changeTrial(change: object): void {
  const trial = bench.trial();
  if (trial !== undefined) replaceTrialOfUpdate(bench.dataDir, { ...trial, ...change });
}

function openTrialOfNewerCommit(): void {
  const { dataDir, folder, taken } = bench;
  const limits = { proveWithinMinutes: 3, maxEndsBeforeProof: 0 };
  openTrialOfUpdate(dataDir, { folder, left: taken, taken: NEWER, limits, tablesOfLeft: 14 });
}

async function judgeWithLookThatFailsAfter(change: () => void): Promise<number> {
  const lookThatFails = () => {
    change();
    return Promise.reject(new Error("The look broke."));
  };
  const running = judging.judge({ looksFromCheapest: [lookThatFails] });
  await waitOnTheClockUntil(() => judging.told.length === 1);
  judging.end(FAILED);
  return running;
}

const WHY_AFTER_TWO = [
  "It was started 2 times and did not prove itself: the last time it ended with exit code 1. The last it printed:",
  "no such module",
];

describe("a version on trial that ends before it proved itself", () => {
  it("ends the program with its code while its starts are as many as the endings allowed, and keeps how it ended", async () => {
    expect(await judging.judge()).toBe(1);

    expect(bench.trial()).toEqual({
      folder: bench.folder,
      left: bench.left,
      taken: bench.taken,
      limits: { proveWithinMinutes: 7, maxEndsBeforeProof: 1 },
      tablesOfLeft: SCHEMA_VERSION,
      judgeBegan: true,
      timesStarted: 1,
      endOfLastStart: { how: "it ended with exit code 1", lastPrinted: "no such module" },
    });
    expect(judging.calls).toEqual(["started"]);
    expect(judging.told).toEqual([]);
    expect(bench.commits()).toMatchObject({ runtime: bench.taken, previous: bench.left });
  });

  it("is given up at the first start past them, and the next start serves the previous version unjudged", async () => {
    await judging.judge();
    expect(await judging.judge()).toBe(1);

    expect(judging.told).toEqual([
      [
        `boros: commit ${shortOf(bench.taken)} was taken and did not prove itself, and ${shortOf(bench.left)} runs again`,
        "What was wrong with it:",
        ...WHY_AFTER_TWO.map((line) => `  ${line}`),
      ].join("\n"),
    ]);
    expect(bench.commits()).toEqual({ runtime: bench.left, previous: undefined, discarded: bench.taken });
    expect(bench.trial()).toBeUndefined();
    expect((await bench.records()).at(-1)).toMatchObject({ stage: "trial", said: WHY_AFTER_TWO.join("\n") });

    const looked = judging.looked.length;
    const serving = judging.judge();
    await waitOnTheClockUntil(() => judging.startsCounted.length === 3);
    judging.end({ ...FAILED, exitCode: 9 });
    expect(await serving).toBe(9);
    expect(judging.looked).toHaveLength(looked);
    expect(judging.told).toHaveLength(1);
  });

  it("is given up at its first end when none is allowed, and that it printed nothing is told", async () => {
    changeTrial({ limits: { proveWithinMinutes: 1, maxEndsBeforeProof: 0 } });
    judging.onWait = () => judging.end({ exitCode: 0, how: "it ended with exit code 0", lastPrinted: "" });

    expect(await judging.judge()).toBe(0);

    expect(judging.told.join("").split("\n").at(-1)).toBe(
      "  It was started 1 time and did not prove itself: the last time it ended with exit code 0. It printed nothing.",
    );
  });
});

describe("a trial that is not the one of the version that runs", () => {
  it("of a newer commit that the version itself took is left as that version wrote it", async () => {
    changeTrial({ timesStarted: 5 });
    let written = "";
    judging.onWait = () => {
      openTrialOfNewerCommit();
      written = readFileSync(file, "utf8");
      judging.end({ exitCode: 5, how: "it ended with exit code 5", lastPrinted: "" });
    };

    expect(await judging.judge()).toBe(5);

    expect(readFileSync(file, "utf8")).toBe(written);
    expect(judging.calls).toEqual(["started"]);
    expect(judging.told).toEqual([]);
  });

  it("of a newer commit is left alone by a version that proves itself after it opened that trial", async () => {
    judging.wrong.pass = undefined;
    let written = "";
    judging.onLook = () => {
      openTrialOfNewerCommit();
      written = readFileSync(file, "utf8");
      judging.onLook = () => {};
    };
    const running = judging.judge();
    await waitOnTheClockUntil(() => judging.looked.length === 3);
    judging.end(FAILED);

    await running;
    expect(readFileSync(file, "utf8")).toBe(written);
  });

  it("is not opened again when a taking that failed closed it meanwhile, and nothing goes back", async () => {
    changeTrial({ timesStarted: 5 });
    judging.onWait = () => {
      closeTrialOfUpdate(bench.dataDir);
      judging.end(FAILED);
    };

    expect(await judging.judge()).toBe(1);

    expect(bench.trial()).toBeUndefined();
    expect(judging.calls).toEqual(["started"]);
    expect(judging.told).toEqual([]);
  });

  it.each(["before the start", "while it is judged"])(
    "is closed without a word when the owner put the previous version back %s",
    async (when) => {
      changeTrial({ timesStarted: 5 });
      const putBack = () => {
        renameSync(bench.folder, bench.discarded);
        renameSync(bench.previous, bench.folder);
      };
      if (when === "before the start") putBack();
      judging.onWait = () => {
        putBack();
        judging.end(FAILED);
      };

      const running = judging.judge();
      await waitOnTheClockUntil(() => judging.startsCounted.length === 1 && bench.trial() === undefined);
      judging.end(FAILED);

      expect(await running).toBe(1);
      expect(judging.calls).toEqual(["started"]);
      expect(judging.told).toEqual([]);
      expect(bench.commits()).toMatchObject({ runtime: bench.left });
    },
  );
});

describe("a trial that cannot be judged", () => {
  it("judges on when the commit of the runtime folder cannot be read", async () => {
    rmSync(join(bench.folder, ".git"), { recursive: true });
    await judging.judge();
    expect(bench.trial()).toMatchObject({ timesStarted: 1, endOfLastStart: { how: FAILED.how } });

    expect(await judging.judge()).toBe(1);

    const [first = ""] = judging.told.join("").split("\n");
    expect(first).toBe(
      `boros: commit ${shortOf(bench.taken)} was taken and did not prove itself, and it stays the version that runs, since the previous one could not be put back: the last recorded move put commit ${shortOf(bench.taken)} in ${bench.folder}, where there is no commit that git can read now`,
    );
    expect(judging.told).toHaveLength(1);
    expect(bench.trial()).toBeUndefined();
  });

  it("is told and removed when its file does not read as a trial, and the version is served", async () => {
    writeFileSync(file, "{}");
    const running = judging.judge();
    await waitOnTheClockUntil(() => judging.startsCounted.length === 1);
    judging.end(FAILED);

    expect(await running).toBe(1);
    expect(judging.told).toEqual([
      "boros: the version that starts is not judged: the file of its trial does not read as one",
    ]);
    expect(existsSync(file)).toBe(false);
    expect(judging.looked).toEqual([]);
  });

  it("is told and removed when the system does not let it be read, and the version is served", async () => {
    rmSync(file);
    mkdirSync(file);
    const running = judging.judge();
    await waitOnTheClockUntil(() => judging.startsCounted.length === 1);
    judging.end(FAILED);

    expect(await running).toBe(1);
    expect(judging.told).toEqual([
      expect.stringMatching(/^boros: the version that starts is not judged: EISDIR/),
    ]);
    expect(existsSync(file)).toBe(false);
  });

  it("is removed when it can be deleted and not written, as on a full disk, so that nothing is held", async () => {
    mkdirSync(`${file}.${process.pid}.tmp`);
    const running = judging.judge();
    await waitOnTheClockUntil(() => judging.startsCounted.length === 1);
    judging.end({ ...FAILED, exitCode: 8 });

    expect(await running).toBe(8);
    expect(judging.told).toEqual([
      expect.stringMatching(/^boros: the version that starts is not judged: EISDIR[^;]*$/),
    ]);
    expect(existsSync(file)).toBe(false);
    expect(judging.looked).toEqual([]);
  });

  it("starts nothing when it can be neither written nor removed, for the service to start the judge again", async () => {
    chmodSync(bench.dataDir, 0o500);

    expect(await judging.judge()).toBe(1);

    expect(judging.calls).toEqual([]);
    expect(judging.told).toEqual([expect.stringMatching(NOT_REMOVED)]);
    expect(bench.trial()).toMatchObject({ timesStarted: 0 });
  });

  it("has the version ended when its proof can be neither written nor told by removing it", async () => {
    judging.wrong.pass = undefined;
    judging.onLook = () => chmodSync(bench.dataDir, 0o500);

    expect(await judging.judge()).toBe(0);

    expect(judging.calls).toEqual(["started", "ended in time"]);
    expect(judging.told).toEqual([expect.stringMatching(NOT_REMOVED)]);
    expect(bench.trial()).toMatchObject({ timesStarted: 1, judgeBegan: true });
  });

  it("is removed when a look fails outright, and the version goes on", async () => {
    expect(await judgeWithLookThatFailsAfter(() => {})).toBe(1);

    expect(judging.told).toEqual(["boros: the version that starts is not judged: The look broke."]);
    expect(judging.calls).toEqual(["started"]);
    expect(existsSync(file)).toBe(false);
  });

  it("is not missed when it was closed by then, and the version goes on", async () => {
    await judgeWithLookThatFailsAfter(() => closeTrialOfUpdate(bench.dataDir));

    expect(judging.told).toEqual(["boros: the version that starts is not judged: The look broke."]);
    expect(judging.calls).toEqual(["started"]);
  });

  it("is left when it is by then the one of a newer commit that the version took", async () => {
    await judgeWithLookThatFailsAfter(openTrialOfNewerCommit);

    expect(bench.trial()).toMatchObject({ taken: NEWER });
  });

  it("is told when it can no longer be written, and the program ends with the code of the version", async () => {
    judging.onWait = () => {
      chmodSync(bench.dataDir, 0o500);
      judging.end(FAILED);
    };

    expect(await judging.judge()).toBe(1);

    expect(judging.told).toEqual([expect.stringMatching(NOT_REMOVED)]);
  });
});
