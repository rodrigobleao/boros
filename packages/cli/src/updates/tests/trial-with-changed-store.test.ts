import { renameSync, rmSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ASKED_BEFORE,
  askFor,
  copyOf,
  databaseOf,
  givenUpOf,
  hasStoreGivenUp,
  openChangedStore,
  PREVIOUS_VERSION,
  readStreamsAndClose,
} from "../../testing/changed-store.ts";
import { type JudgeBench, prepareJudgeOf } from "../../testing/judge-bench.ts";
import { openTrialBench, type TrialBench } from "../../testing/trial-bench.ts";
import { commitOf } from "../commit.ts";
import { readUnprovenVersion } from "../unproven-version.ts";
import { changeOpenTrialOf } from "../update-trial.ts";

const FAILED = { exitCode: 1, how: "it ended with exit code 1", lastPrinted: "" };
const WHY = "It did not prove itself in 7 minutes.\nNo pass.";

vi.mock("@boros/jobs", async (actual) => ({
  ...(await actual<object>()),
  ownStart: () => "now",
  startOf: async (pid: number) => (pid === process.pid ? "now" : undefined),
}));

let bench: TrialBench;
let judging: JudgeBench;
beforeEach(async () => {
  bench = await openTrialBench({ previous: PREVIOUS_VERSION });
  await askFor(ASKED_BEFORE, bench.openStore());
  openChangedStore(bench).close();
  judging = prepareJudgeOf(bench);
  judging.wrong.pass = "No pass.";
});
afterEach(() => bench.remove());

const shortOf = (commit: string) => commit.slice(0, 10);
const nothingLost = () =>
  `The store of that version is kept at ${givenUpOf(bench)}, and the store that was put back lacks nothing that was asked, recorded or done in it.`;

function toldOfWayBack(ofStore: string): string {
  return [
    `boros: commit ${shortOf(bench.taken)} was taken and did not prove itself, and ${shortOf(bench.left)} runs again`,
    "What was wrong with it:",
    "  It did not prove itself in 7 minutes.",
    "  No pass.",
    "What became of its store:",
    ...ofStore.split("\n").map((line) => `  ${line}`),
  ].join("\n");
}

function toldThatNothingMoved(why: string): string {
  return [
    `boros: commit ${shortOf(bench.taken)} was taken and did not prove itself, and it stays the version that runs, since the previous one could not be put back: ${why}`,
    "What was wrong with it:",
    "  It did not prove itself in 7 minutes.",
    "  No pass.",
  ].join("\n");
}

async function expectPreviousVersionBack(): Promise<void> {
  expect(bench.commits()).toEqual({ runtime: bench.left, previous: undefined, discarded: bench.taken });
  expect(await readStreamsAndClose(bench.openStore())).toEqual([ASKED_BEFORE]);
  expect(bench.trial()).toBeUndefined();
  expect(readUnprovenVersion(bench.dataDir)).toEqual({ kind: "none" });
}

function leaveVerdict(ofStore?: string): void {
  const givenUp = ofStore === undefined ? { why: WHY } : { why: WHY, ofStore };
  changeOpenTrialOf(bench.taken, bench.dataDir, (open) => ({ ...open, givenUp }));
}

function leaveFoldersPutBack(): void {
  renameSync(bench.folder, bench.discarded);
  renameSync(bench.previous, bench.folder);
}

async function judgeWithServedEndingAtOnce(): Promise<(string | undefined)[]> {
  const served: (string | undefined)[] = [];
  const exitCode = await judging.judge({
    startServe: () => {
      served.push(commitOf(bench.folder));
      return { pid: 4_000_001, ended: Promise.resolve(FAILED), tellToEnd: () => {}, endInTime: () => {} };
    },
  });
  expect(exitCode).toBe(1);
  return served;
}

describe("a version on trial that changed the tables and did not prove itself", () => {
  it("gives way to the previous one with the store that it reads, and the owner is told of both", async () => {
    expect(await judging.judge()).toBe(0);

    await expectPreviousVersionBack();
    expect(judging.told).toEqual([toldOfWayBack(nothingLost())]);
    expect(judging.calls).toEqual(["started", "went back", "ended in time"]);
  });

  it("stays and is not ended when nothing can move, and its trial is closed for it to begin its work", async () => {
    rmSync(copyOf(bench));
    let isOpen = true;
    await judging.judge({
      say: (line) => {
        judging.told.push(line);
        isOpen = bench.trial() !== undefined;
        judging.end(FAILED);
      },
    });

    expect(isOpen).toBe(false);
    expect(judging.calls).toEqual(["started", "went back"]);
    const why = `There is no copy of the database from before version ${copyOf(bench).split("-").at(-1)}, at ${copyOf(bench)}.`;
    expect(judging.told).toEqual([toldThatNothingMoved(why)]);
    expect(readUnprovenVersion(bench.dataDir)).toMatchObject({ unproven: { whyNotPutBack: why } });
    expect(bench.commits()).toMatchObject({ runtime: bench.taken, previous: bench.left });
  });
});

describe("a start that finds a verdict on a version that changed the tables", () => {
  it("puts the store back first when the previous version is in place already", async () => {
    leaveVerdict();
    leaveFoldersPutBack();

    expect(await judgeWithServedEndingAtOnce()).toEqual([bench.left]);

    await expectPreviousVersionBack();
    expect(hasStoreGivenUp(bench)).toBe(true);
    expect(judging.told).toEqual([toldOfWayBack(nothingLost())]);
  });

  it("only tells when both are in place, with what the one before it wrote of the store", async () => {
    const ofStore = "The store is kept aside.\nIt held one more request.";
    leaveVerdict(ofStore);
    leaveFoldersPutBack();
    renameSync(copyOf(bench), databaseOf(bench));

    await judgeWithServedEndingAtOnce();

    expect(judging.calls).toEqual([]);
    expect(judging.told).toEqual([toldOfWayBack(ofStore)]);
    await expectPreviousVersionBack();
  });

  it("serves the version on trial from its folder again when the store cannot be put back any more", async () => {
    leaveVerdict();
    leaveFoldersPutBack();
    rmSync(copyOf(bench));

    expect(await judgeWithServedEndingAtOnce()).toEqual([bench.taken]);

    expect(bench.commits()).toEqual({ runtime: bench.taken, previous: bench.left, discarded: undefined });
    expect(await readStreamsAndClose(openChangedStore(bench))).toEqual([ASKED_BEFORE]);
    expect(bench.trial()).toBeUndefined();
  });

  it("says that the version on trial is gone when it cannot take its folder again either", async () => {
    leaveVerdict();
    leaveFoldersPutBack();
    rmSync(copyOf(bench));
    rmSync(bench.discarded, { recursive: true });

    await judgeWithServedEndingAtOnce();

    const why = `There is no copy of the database from before version ${copyOf(bench).split("-").at(-1)}, at ${copyOf(bench)}.`;
    const whyNotAgain = `commit ${shortOf(bench.taken)} could not be put in ${bench.folder} again, which holds commit ${shortOf(bench.left)}, and that one cannot read the database: it is not in ${bench.discarded} any more`;
    expect(judging.told).toEqual([toldThatNothingMoved(`${why}; ${whyNotAgain}`)]);
  });
});
