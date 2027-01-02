import { MS_PER_MINUTE } from "@boros/kernel";
import { afterEach, describe, expect, it } from "vitest";
import { COMMIT, logAt, RUNS, rerunOf, SUITES } from "../../testing/judging.ts";
import {
  BRANCH_SUITE,
  branchRun,
  checkIn,
  TRUNK_SUITE,
  trunkChecksOf,
  trunkRun,
} from "../../testing/judging-trunk.ts";
import { BLOG, REPOSITORY, shopWith, stages } from "../../testing/shop.ts";

const stage = stages();
afterEach(() => stage.close());

const SEEN = (id: number) => `https://github.com/${REPOSITORY}/runs/${id}`;
const NOT_JUDGED = `The checks at the remote did not judge the commit ${COMMIT}:`;
const STOOD = {
  kind: "passed",
  standsOn: { address: "https://github.com/acme/shop/actions/runs/41", number: 41 },
};

const passedOnBranch = checkIn(BRANCH_SUITE, "verify", "success", 3);
const lookup = checkIn(TRUNK_SUITE, "lookup", "success", 5);
const standing = checkIn(TRUNK_SUITE, "stands on run 41", "success", 6);

const totalOf = (waits: readonly number[]) => waits.reduce((sum, ms) => sum + ms, 0);

describe("the trunk, which GitHub checks on a push of its own", () => {
  it("is answered by its own run, and not by the checks of a branch that hold the same commit", async () => {
    const { checks, project, waits } = trunkChecksOf(await stage.open(), [
      { suites: [branchRun], runs: [passedOnBranch] },
      {
        suites: [branchRun, trunkRun("queued")],
        runs: [passedOnBranch, checkIn(TRUNK_SUITE, "lookup", null)],
      },
      { suites: [branchRun, trunkRun()], runs: [passedOnBranch, lookup, standing] },
    ]);

    expect(await checks.judgeTrunk(project, COMMIT)).toStrictEqual(STOOD);
    expect(waits).toEqual([15_000, 15_000]);
  });

  it("names no earlier run when its checks ran, and is not refused by a check that GitHub gives no suite", async () => {
    const own = checkIn(TRUNK_SUITE, "verify", "success", 7);
    const ofNoSuite = { ...checkIn(TRUNK_SUITE, "elsewhere", "failure", 9), check_suite: null };
    const standingOnBranch = checkIn(BRANCH_SUITE, "stands on run 41", "success", 4);
    const { checks, project, waits } = trunkChecksOf(await stage.open(), [
      { suites: [branchRun, trunkRun()], runs: [passedOnBranch, standingOnBranch, ofNoSuite, lookup, own] },
    ]);

    expect(await checks.judgeTrunk(project, COMMIT)).toStrictEqual({ kind: "passed" });
    expect(waits).toEqual([]);
  });

  it("is not refused by a check of a branch, and is refused by its own", async () => {
    const refusedOnBranch = checkIn(BRANCH_SUITE, "verify", "failure", 3);
    const passing = trunkChecksOf(await stage.open(), [
      {
        suites: [trunkRun(), branchRun],
        runs: [refusedOnBranch, checkIn(TRUNK_SUITE, "verify", "success", 7)],
      },
    ]);
    expect(await passing.checks.judgeTrunk(passing.project, COMMIT)).toStrictEqual({ kind: "passed" });

    const refusing = trunkChecksOf(await stage.open(), [
      {
        suites: [trunkRun("in_progress"), branchRun],
        runs: [passedOnBranch, standing, checkIn(TRUNK_SUITE, "verify", "failure", 7)],
      },
    ]);
    expect(await refusing.checks.judgeTrunk(refusing.project, COMMIT)).toStrictEqual({
      kind: "failed",
      gate: "verify",
      detail: `The check verify at the remote ended as failure. ${SEEN(7)}`,
    });
    expect(refusing.waits).toEqual([]);
  });

  it("is the branch that the project names at its remote, when it has another name there", async () => {
    const opened = await stage.open();
    const { checks } = trunkChecksOf(opened, [
      {
        suites: [trunkRun(), { id: 9, head_branch: "stable", status: "completed" }],
        runs: [checkIn(TRUNK_SUITE, "verify", "failure", 3), { ...standing, check_suite: { id: 9 } }],
      },
    ]);
    const remote = {
      url: "https://github.com/acme/shop.git",
      branch: "stable",
      credentials: opened.helper.program,
    };
    const ofChecks = { repository: REPOSITORY, startTimeoutMinutes: 5 };
    const project = shopWith(opened.helper.program, { remote, checks: ofChecks });

    expect(await checks.judgeTrunk(project, COMMIT)).toStrictEqual(STOOD);
  });

  it("is not asked about in a project that names neither checks nor a remote, and the question says so", async () => {
    const { checks } = trunkChecksOf(await stage.open(), []);

    await expect(checks.judgeTrunk(BLOG, COMMIT)).rejects.toThrow(
      "The project blog names no checks at its remote.",
    );
  });

  it("is asked of the runs and then of their checks, once each, and so is a candidate", async () => {
    const opened = await stage.open();
    const { checks, project } = trunkChecksOf(opened, [{ suites: [trunkRun()], runs: [lookup, standing] }]);

    expect(await checks.judge(project, COMMIT)).toStrictEqual({ kind: "passed" });
    expect(opened.github.asked()).toEqual([`GET ${SUITES}`, `GET ${RUNS}`]);
    expect(await checks.judgeTrunk(project, COMMIT)).toStrictEqual(STOOD);
    expect(opened.github.asked().slice(2)).toEqual([`GET ${SUITES}`, `GET ${RUNS}`]);
  });
});

describe("a trunk that GitHub starts no check for", () => {
  it("is answered by all the checks of its commit once the wait for a start is over, and names no earlier run", async () => {
    const onBranch = checkIn(BRANCH_SUITE, "stands on run 41", "success", 4);
    const { checks, project, waits } = trunkChecksOf(await stage.open(), [
      { suites: [branchRun], runs: [passedOnBranch, onBranch, { ...lookup, check_suite: null }] },
    ]);

    expect(await checks.judgeTrunk(project, COMMIT)).toStrictEqual({ kind: "passed" });
    expect(totalOf(waits)).toBe(3 * MS_PER_MINUTE);
  });

  it("is refused then by a check of a branch that refused the commit", async () => {
    const { checks, project, waits } = trunkChecksOf(await stage.open(), [
      { suites: [branchRun], runs: [checkIn(BRANCH_SUITE, "verify", "failure", 3)] },
    ]);

    expect(await checks.judgeTrunk(project, COMMIT)).toMatchObject({ kind: "failed", gate: "verify" });
    expect(totalOf(waits)).toBe(3 * MS_PER_MINUTE);
  });

  it("is waited for no longer than the project gives its checks", async () => {
    const { checks, project, waits } = trunkChecksOf(
      await stage.open(),
      [{ suites: [branchRun], runs: [passedOnBranch] }],
      {},
      { timeoutMinutes: 1 },
    );

    expect(await checks.judgeTrunk(project, COMMIT)).toStrictEqual({ kind: "passed" });
    expect(totalOf(waits)).toBe(MS_PER_MINUTE);
  });

  it("is not judged when its commit has no check at all", async () => {
    const { checks, project, waits } = trunkChecksOf(await stage.open(), [
      { suites: [trunkRun()], runs: [] },
    ]);

    await expect(checks.judgeTrunk(project, COMMIT)).rejects.toThrow(
      new Error(`${NOT_JUDGED} no check was started for it.`),
    );
    expect(totalOf(waits)).toBe(3 * MS_PER_MINUTE);
  });
});

describe("a run of the trunk that has not ended", () => {
  it("is waited for, though every check that it listed so far ended well", async () => {
    const { checks, project, waits } = trunkChecksOf(await stage.open(), [
      { suites: [trunkRun("in_progress")], runs: [lookup] },
      { suites: [trunkRun("in_progress")], runs: [lookup, checkIn(TRUNK_SUITE, "verify", "failure", 7)] },
    ]);

    expect(await checks.judgeTrunk(project, COMMIT)).toMatchObject({ kind: "failed", gate: "verify" });
    expect(waits).toEqual([15_000]);
  });

  it("is not judged when GitHub starts no other check in the time it has for that, and blames nobody", async () => {
    const other = checkIn(3, "audit", "success", 8);
    const { checks, project, waits } = trunkChecksOf(await stage.open(), [
      { suites: [trunkRun("completed", 3), trunkRun("in_progress")], runs: [other, lookup, standing] },
    ]);

    await expect(checks.judgeTrunk(project, COMMIT)).rejects.toThrow(
      new Error(`${NOT_JUDGED} the workflow run of the check lookup did not end in 5 minutes. ${SEEN(5)}`),
    );
    expect(totalOf(waits)).toBe(5 * MS_PER_MINUTE);
  });

  it("is refused by a check that was listed while boros asked whether the run had ended", async () => {
    const before = { suites: [trunkRun("in_progress")], runs: [lookup] };
    const after = {
      suites: [trunkRun()],
      runs: [lookup, checkIn(TRUNK_SUITE, "verify", "failure", 7)],
    };
    const { checks, project } = trunkChecksOf(
      await stage.open(),
      [before, after],
      {},
      { momentLasts: "for one listing" },
    );

    expect(await checks.judgeTrunk(project, COMMIT)).toMatchObject({ kind: "failed", gate: "verify" });
  });

  it("is refused at once by a check that GitHub ended at its time limit", async () => {
    const overTime = "##[error]The job has exceeded the maximum execution time of 30 minutes.\n";
    const { checks, project, waits } = trunkChecksOf(
      await stage.open(),
      [{ suites: [trunkRun("in_progress")], runs: [checkIn(TRUNK_SUITE, "verify", "cancelled", 7)] }],
      logAt(7, overTime),
    );

    expect(await checks.judgeTrunk(project, COMMIT)).toMatchObject({ kind: "failed", gate: "verify" });
    expect(waits).toEqual([]);
  });

  it("has a check that GitHub ended run again only once it ended, and counts no run of a branch", async () => {
    const dropped = checkIn(TRUNK_SUITE, "verify", "cancelled", 7);
    const onBranch = checkIn(BRANCH_SUITE, "verify", "cancelled", 3);
    const again = checkIn(TRUNK_SUITE, "verify", "success", 8);
    const { checks, project, waits, changed } = trunkChecksOf(
      await stage.open(),
      [
        { suites: [branchRun, trunkRun("in_progress")], runs: [onBranch, dropped] },
        { suites: [branchRun, trunkRun()], runs: [onBranch, dropped] },
        { suites: [branchRun, trunkRun()], runs: [onBranch, dropped, again] },
      ],
      { [rerunOf(7)]: { status: 201, body: {} } },
      { reruns: 1 },
    );

    expect(await checks.judgeTrunk(project, COMMIT)).toStrictEqual({ kind: "passed" });
    expect(changed()).toEqual([`POST ${rerunOf(7)}`]);
    expect(waits).toEqual([15_000, 15_000]);
  });

  it("is not waited for when no check of it is listed: other programs leave empty ones that never end", async () => {
    const { checks, project, waits } = trunkChecksOf(await stage.open(), [
      {
        suites: [trunkRun("queued", 8), { id: 9, head_branch: null, status: null }, trunkRun()],
        runs: [lookup, standing],
      },
    ]);

    expect(await checks.judgeTrunk(project, COMMIT)).toStrictEqual(STOOD);
    expect(waits).toEqual([]);
  });
});

describe("a check that says which run the trunk stands on", () => {
  it.each([
    ["was skipped", "stands on run 41", "skipped"],
    ["ended as neutral", "stands on run 41", "neutral"],
    ["names no run", "stands on run", "success"],
    ["names no run after a space", "stands on run ", "success"],
    ["names a run that is no number", "stands on run four", "success"],
    ["goes on after the number", "stands on run 41 again", "success"],
    ["starts with other words", "it stands on run 41", "success"],
    ["is written another way", "Stands on run 41", "success"],
    ["names the run zero, which is none", "stands on run 0", "success"],
    ["names a number that starts with zero", "stands on run 041", "success"],
    ["names a number that no run has", `stands on run ${"9".repeat(20)}`, "success"],
  ])("says nothing when it %s", async (_how, name, conclusion) => {
    const { checks, project } = trunkChecksOf(await stage.open(), [
      { suites: [trunkRun()], runs: [lookup, checkIn(TRUNK_SUITE, name, conclusion, 6)] },
    ]);

    expect(await checks.judgeTrunk(project, COMMIT)).toStrictEqual({ kind: "passed" });
  });

  it("is found among others of its name that say nothing", async () => {
    const { checks, project } = trunkChecksOf(await stage.open(), [
      {
        suites: [trunkRun()],
        runs: [
          checkIn(TRUNK_SUITE, "stands on run 12", "skipped", 7),
          checkIn(TRUNK_SUITE, `stands on run ${"3".repeat(20)}`, "success", 8),
          standing,
        ],
      },
    ]);

    expect(await checks.judgeTrunk(project, COMMIT)).toStrictEqual(STOOD);
  });
});
