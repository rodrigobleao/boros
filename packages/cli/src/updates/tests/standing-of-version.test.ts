import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CommitIdSchema, InstantSchema } from "@boros/kernel";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { waitOnTheClockUntil } from "../../testing/clock-wait.ts";
import { type JudgeBench, prepareJudgeOf } from "../../testing/judge-bench.ts";
import { openTrialBench, type TrialBench } from "../../testing/trial-bench.ts";
import { findStandingOfVersion } from "../standing-of-version.ts";
import { keepUnprovenVersion, readUnprovenVersion } from "../unproven-version.ts";
import { closeTrialOfUpdate, openTrialOfUpdate } from "../update-trial.ts";

const disk = vi.hoisted(() => ({ afterNextRead: () => {} }));
vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  return {
    ...fs,
    readFileSync: (path: string, encoding: "utf8") => {
      const afterRead = disk.afterNextRead;
      disk.afterNextRead = () => {};
      try {
        return fs.readFileSync(path, encoding);
      } finally {
        afterRead();
      }
    },
  };
});

const NEWER = CommitIdSchema.parse("c".repeat(40));
const ENDED = { exitCode: 0, how: "it ended with exit code 0", lastPrinted: "" };
const NOTHING_AGAINST_IT = { kind: "nothingAgainstIt" };

let bench: TrialBench;
let judging: JudgeBench;
let trialFile: string;
let markFile: string;
beforeEach(async () => {
  bench = await openTrialBench();
  judging = prepareJudgeOf(bench);
  trialFile = join(bench.dataDir, "update-trial.json");
  markFile = join(bench.dataDir, "unproven-version.json");
});
afterEach(() => {
  disk.afterNextRead = () => {};
  bench.remove();
});

function unprovenVersionTaken() {
  return {
    commit: bench.taken,
    why: "No pass.",
    whyNotPutBack: "The previous version is missing.",
    since: InstantSchema.parse(5_000),
  };
}

function keepMarkAndCloseTrial(): void {
  keepUnprovenVersion(bench.dataDir, unprovenVersionTaken());
  closeTrialOfUpdate(bench.dataDir);
}

function openTrialOfNewerCommit(): void {
  const { dataDir, folder, taken } = bench;
  const limits = { proveWithinMinutes: 3, maxEndsBeforeProof: 0 };
  openTrialOfUpdate(dataDir, { folder, left: taken, taken: NEWER, limits, tablesOfLeft: 14 });
}

function standingOf(commit = bench.taken) {
  return findStandingOfVersion(commit, bench.dataDir);
}

describe("how the commit that runs stands", () => {
  it("is on trial while its trial is open, which says nothing of another commit", () => {
    expect(standingOf()).toEqual({ kind: "onTrial", trial: bench.trial() });
    expect(standingOf(bench.left)).toEqual(NOTHING_AGAINST_IT);
  });

  it("has nothing against it when there is no trial", () => {
    closeTrialOfUpdate(bench.dataDir);

    expect(standingOf()).toEqual(NOTHING_AGAINST_IT);
  });

  it("has nothing against it once it passed its trial, and no mark is left", async () => {
    const running = judging.judge();
    await waitOnTheClockUntil(() => bench.trial() === undefined);
    judging.end(ENDED);
    await running;

    expect(standingOf()).toEqual(NOTHING_AGAINST_IT);
    expect(readUnprovenVersion(bench.dataDir)).toEqual({ kind: "none" });
  });

  it("has nothing against it when it was put back, and no mark is left of the one given up", async () => {
    judging.wrong.pass = "No pass.";

    await judging.judge();

    expect(bench.commits()).toMatchObject({ runtime: bench.left });
    expect(standingOf(bench.left)).toEqual(NOTHING_AGAINST_IT);
    expect(readUnprovenVersion(bench.dataDir)).toEqual({ kind: "none" });
  });

  it("is that it did not prove itself and stays when the mark names it, and nothing of another commit", () => {
    keepMarkAndCloseTrial();

    expect(standingOf()).toEqual({ kind: "unprovenAndStays", unproven: unprovenVersionTaken() });
    expect(standingOf(NEWER)).toEqual(NOTHING_AGAINST_IT);
  });

  it("is that it stays also when the judge died before it closed the trial", () => {
    keepUnprovenVersion(bench.dataDir, unprovenVersionTaken());

    expect(standingOf()).toMatchObject({ kind: "unprovenAndStays" });
  });

  it("sees the mark when the judge writes it and closes the trial between the two reads", () => {
    disk.afterNextRead = keepMarkAndCloseTrial;

    expect(standingOf()).toMatchObject({ kind: "unprovenAndStays" });
  });
});

describe("a standing that cannot be told", () => {
  it("is so when the commit that runs is not known", () => {
    expect(findStandingOfVersion(undefined, bench.dataDir)).toEqual({
      kind: "cannotBeTold",
      why: "It is not known which commit of boros runs.",
    });
  });

  it("is so when the file of the trial does not read as one, unless the mark names the commit", () => {
    writeFileSync(trialFile, "{}");
    expect(standingOf()).toEqual({
      kind: "cannotBeTold",
      why: "The file of the trial of an update does not read as one.",
    });

    keepUnprovenVersion(bench.dataDir, unprovenVersionTaken());
    expect(standingOf()).toMatchObject({ kind: "unprovenAndStays" });
  });

  it("is so when the system does not let the trial be read", () => {
    rmSync(trialFile);
    mkdirSync(trialFile);

    const standing = standingOf();

    if (standing.kind !== "cannotBeTold") throw new Error(`It was told as ${standing.kind}.`);
    expect(standing.why.startsWith("The file of the trial of an update cannot be read: EISDIR")).toBe(true);
  });

  it("is so when the mark cannot be read, unless the trial names the commit", () => {
    writeFileSync(markFile, "{}");
    expect(standingOf()).toMatchObject({ kind: "onTrial" });

    closeTrialOfUpdate(bench.dataDir);
    expect(standingOf()).toEqual({
      kind: "cannotBeTold",
      why: `The file ${markFile} names no version that did not prove itself.`,
    });
  });
});

describe("the trial of another version", () => {
  it("leaves the mark while it is only opened, since the version marked still runs until the taking is done", () => {
    keepMarkAndCloseTrial();

    openTrialOfNewerCommit();

    expect(standingOf()).toMatchObject({ kind: "unprovenAndStays" });
    expect(standingOf(NEWER)).toMatchObject({ kind: "onTrial" });
  });
});
