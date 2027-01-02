import { afterEach, describe, expect, it } from "vitest";
import { COMMIT, listedForMinutes, minutesWaited, type Run } from "../../testing/judging.ts";
import {
  BRANCH_SUITE,
  branchRun,
  checkIn,
  type ListedSuite,
  TRUNK_SUITE,
  trunkChecksOf,
  trunkRun,
} from "../../testing/judging-trunk.ts";
import { REPOSITORY, stages } from "../../testing/shop.ts";

const stage = stages();
afterEach(() => stage.close());

const SEEN = (id: number) => `https://github.com/${REPOSITORY}/runs/${id}`;
const NOT_JUDGED = `The checks at the remote did not judge the commit ${COMMIT}:`;
const PASSED = { kind: "passed" };

const unendedBranchRun: ListedSuite = { ...branchRun, status: "in_progress" };

const earlierRunUnderWay = checkIn(BRANCH_SUITE, "earlier-run", null, 5);
const earlierRun = checkIn(BRANCH_SUITE, "earlier-run", "success", 5);
const keyScan = checkIn(BRANCH_SUITE, "key-scan", "success", 6);
const standing = checkIn(BRANCH_SUITE, "stands on run 41", "success", 7);
const skippedJobs = [
  checkIn(BRANCH_SUITE, "static", "skipped", 8),
  checkIn(BRANCH_SUITE, "verify", "skipped", 9),
];
const passedJob = checkIn(BRANCH_SUITE, "verify", "success", 9);
const failedJob = checkIn(BRANCH_SUITE, "verify", "failure", 9);

const onlyFirstJobs = { suites: [unendedBranchRun], runs: [earlierRun, keyScan] };
const stoodOnEarlierRun = { suites: [branchRun], runs: [earlierRun, keyScan, standing, ...skippedJobs] };
const REFUSED = {
  kind: "failed",
  gate: "verify",
  detail: `The check verify at the remote ended as failure. ${SEEN(9)}`,
};

describe("a candidate whose round stands on an earlier run", () => {
  it("passes without a wait, and its answer names no earlier run", async () => {
    const { checks, project, waits } = trunkChecksOf(await stage.open(), [stoodOnEarlierRun]);

    expect(await checks.judge(project, COMMIT)).toStrictEqual(PASSED);
    expect(waits).toEqual([]);
  });

  it("is waited for while the look for an earlier run is under way", async () => {
    const { checks, project, waits } = trunkChecksOf(await stage.open(), [
      { suites: [unendedBranchRun], runs: [earlierRunUnderWay, keyScan] },
      stoodOnEarlierRun,
    ]);

    expect(await checks.judge(project, COMMIT)).toStrictEqual(PASSED);
    expect(waits).toEqual([15_000]);
  });

  it("is waited for until its run ended, though every check that it listed so far ended well", async () => {
    const { checks, project, waits } = trunkChecksOf(await stage.open(), [
      onlyFirstJobs,
      { suites: [unendedBranchRun], runs: [earlierRun, keyScan, standing] },
      stoodOnEarlierRun,
    ]);

    expect(await checks.judge(project, COMMIT)).toStrictEqual(PASSED);
    expect(waits).toEqual([15_000, 15_000]);
  });
});

describe("a candidate whose workflow run has not ended", () => {
  it("is refused by a job that the run lists only after its first ones ended well", async () => {
    const { checks, project, waits } = trunkChecksOf(await stage.open(), [
      onlyFirstJobs,
      { suites: [unendedBranchRun], runs: [earlierRun, keyScan, failedJob] },
    ]);

    expect(await checks.judge(project, COMMIT)).toStrictEqual(REFUSED);
    expect(waits).toEqual([15_000]);
  });

  it("is refused by a check that was listed after boros asked whether the run had ended", async () => {
    const { checks, project, waits } = trunkChecksOf(
      await stage.open(),
      [onlyFirstJobs, { suites: [branchRun], runs: [earlierRun, keyScan, failedJob] }],
      {},
      { momentLasts: "for one listing" },
    );

    expect(await checks.judge(project, COMMIT)).toStrictEqual(REFUSED);
    expect(waits).toEqual([]);
  });

  it("is not judged when that run does not end in the time it has to start a check, and blames nobody", async () => {
    const { checks, project, waits, changed } = trunkChecksOf(await stage.open(), [onlyFirstJobs]);

    await expect(checks.judge(project, COMMIT)).rejects.toThrow(
      new Error(
        `${NOT_JUDGED} the workflow run of the check earlier-run did not end in 5 minutes. ${SEEN(5)}`,
      ),
    );
    expect(minutesWaited(waits)).toBe(5);
    expect(changed()).toEqual([]);
  });

  it("is waited for anew after each check that was started", async () => {
    const forMinutes = (minutes: number, runs: Run[]) =>
      listedForMinutes(minutes, runs).map((listed) => ({ suites: [unendedBranchRun], runs: listed }));
    const { checks, project, waits } = trunkChecksOf(await stage.open(), [
      ...forMinutes(4, [earlierRun, keyScan]),
      ...forMinutes(1, [earlierRun, keyScan, passedJob]),
    ]);

    await expect(checks.judge(project, COMMIT)).rejects.toThrow("did not end in 5 minutes.");
    expect(minutesWaited(waits)).toBe(9);
  });

  it("is waited for whatever branch that run is of", async () => {
    const ofTrunk = checkIn(TRUNK_SUITE, "lookup", "success", 3);
    const runs = [...stoodOnEarlierRun.runs, ofTrunk];
    const { checks, project, waits } = trunkChecksOf(await stage.open(), [
      { suites: [branchRun, trunkRun("in_progress")], runs },
      { suites: [branchRun, trunkRun()], runs },
    ]);

    expect(await checks.judge(project, COMMIT)).toStrictEqual(PASSED);
    expect(waits).toEqual([15_000]);
  });

  it("is not waited for when no check of that run is listed", async () => {
    const empty: ListedSuite[] = [
      { ...unendedBranchRun, id: 8 },
      { id: 9, head_branch: null, status: null },
    ];
    const { checks, project, waits } = trunkChecksOf(await stage.open(), [
      { ...stoodOnEarlierRun, suites: [...empty, branchRun] },
    ]);

    expect(await checks.judge(project, COMMIT)).toStrictEqual(PASSED);
    expect(waits).toEqual([]);
  });
});
