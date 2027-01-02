import { describe, expect, it } from "vitest";
import { Closing, WaitGivenUp } from "../../agent/closing.ts";
import type { JobsOfCommit } from "../../gates/remote-checks.ts";
import type { Application } from "../../ports.ts";
import { PROJECT_CHECKED_AFTER_EVERY_STEP } from "../../testing/checked-projects.ts";
import { third } from "../../testing/entry-line.ts";
import { readWhatWasToldStuck } from "../../testing/forge-with-machines.ts";
import { jobsRun, jobsWait, NOT_LISTED, OF_THIRD } from "../../testing/looks-at-jobs.ts";
import { ON_SHOP } from "../../testing/orders-to-hold-back.ts";
import { liftPauseOn, pauseOn } from "../../testing/pauses-given.ts";
import {
  askThirdFirstAndSecond,
  giveCommand,
  lastRoundAskedBy,
  recordRoundSent,
} from "../../testing/rounds-asked.ts";
import type { StuckJobsTold } from "../look-at-jobs-asked.ts";
import { findStuckJobsOfRound } from "../record-stuck-checks.ts";

const COULD_NOT_SAY: StuckJobsTold = { kind: "forge_could_not_say" };
const lookTells = (...stuck: string[]): StuckJobsTold => ({
  kind: "seen",
  stuck,
  jobsWaiting: 4,
  jobsRunning: 0,
});

async function askAboutRoundOfThird(project = PROJECT_CHECKED_AFTER_EVERY_STEP) {
  const { app } = await askThirdFirstAndSecond(project);
  const round = await recordRoundSent(app, third, OF_THIRD);
  const { ask, purpose } = await lastRoundAskedBy(app, third);
  const pending = (await app.store.transaction((tx) => tx.pendingEffects())).find(({ id }) => id === round);
  if (pending === undefined) throw new Error("The round of the third stream does not wait.");
  const ofRound = { purpose, round };
  const answer = async (
    jobs: JobsOfCommit,
    look: StuckJobsTold,
    {
      duringLook = async () => {},
      closing,
    }: { duringLook?: () => Promise<void> } & Pick<Application, "closing"> = {},
  ) => {
    const tellStuckJobsNow = async () => {
      await duringLook();
      return look;
    };
    const asking = { ...app, looksAtJobs: { tellStuckJobsNow }, ...(closing && { closing }) };
    const findStuckJobs = findStuckJobsOfRound(asking, pending, { ...ofRound, ask, commit: OF_THIRD });
    return findStuckJobs?.(jobs);
  };
  const told = (...stuckJobs: string[]) => ({
    type: "ChecksToldStuck",
    ...ofRound,
    commit: OF_THIRD,
    stuckJobs,
    jobsWaiting: 4,
    jobsRunning: 0,
  });
  return {
    app,
    answer,
    told,
    wentOn: { type: "StuckChecksWentOn", ...ofRound },
    log: () => readWhatWasToldStuck(app, third),
  };
}

const UNIT = "name of unit";
const LINT = "name of lint";
const UNIT_WAITS_BESIDE_RUNNING: JobsOfCommit = {
  kind: "job_waits",
  waiting: [{ id: "unit", name: UNIT }],
  running: 1,
};

describe("the question which jobs of a round are stuck", () => {
  it("is none when this process takes no looks", async () => {
    const { app } = await askThirdFirstAndSecond();
    const { id: round, ask, purpose } = await lastRoundAskedBy(app, third);
    const [pending] = await app.store.transaction((tx) => tx.pendingEffects());
    if (pending === undefined) throw new Error("No round waits.");
    expect(findStuckJobsOfRound(app, pending, { round, ask, purpose, commit: OF_THIRD })).toBeUndefined();
  });

  it("answers the stuck jobs of this round alone, and records their names with what the look counted", async () => {
    const { answer, told, log } = await askAboutRoundOfThird();
    expect(await answer(jobsWait("unit", "lint"), lookTells("unit", "of another round"))).toEqual(["unit"]);
    expect(await log()).toStrictEqual([told(UNIT)]);
  });

  it("answers the same jobs again and records nothing while the telling lasts", async () => {
    const { answer, log } = await askAboutRoundOfThird();
    for (let time = 0; time < 3; time++)
      expect(await answer(jobsWait("unit", "lint"), lookTells("unit", "lint"))).toEqual(["unit", "lint"]);
    expect(await answer(jobsWait("unit", "lint"), lookTells("lint"))).toEqual(["lint"]);
    expect(await answer(jobsWait("unit", "lint"), lookTells())).toEqual([]);
    expect(await log()).toHaveLength(1);
  });

  it("records another job of the round that gets stuck beside one that was told", async () => {
    const { answer, told, log } = await askAboutRoundOfThird();
    await answer(jobsWait("unit", "lint"), lookTells("unit"));
    expect(await answer(jobsWait("unit", "lint"), lookTells("unit", "lint"))).toEqual(["unit", "lint"]);
    expect(await log()).toStrictEqual([told(UNIT), told(UNIT, LINT)]);
  });

  it.each([
    ["waits and was not called stuck", jobsWait("unit"), lookTells("lint")],
    ["waits, and the forge could not be read", jobsWait("unit"), COULD_NOT_SAY],
    ["runs", jobsRun(1), lookTells("unit")],
    ["is not listed", NOT_LISTED, lookTells("unit")],
  ])("answers none and records nothing when its job %s", async (_does, jobs, look) => {
    const { answer, log } = await askAboutRoundOfThird();
    expect(await answer(jobs, look)).toEqual([]);
    expect(await log()).toEqual([]);
  });

  it("tells nothing on a look that is older than the start of a job of the round", async () => {
    const { answer, log } = await askAboutRoundOfThird();
    expect(await answer(UNIT_WAITS_BESIDE_RUNNING, lookTells("unit"))).toEqual([]);
    expect(await log()).toEqual([]);
  });
});

describe("a round that was told stuck", () => {
  it.each([
    ["a job of it runs beside the stuck one", UNIT_WAITS_BESIDE_RUNNING],
    ["its job runs", jobsRun(1)],
    ["none of its jobs waits", jobsRun(0)],
  ])("is said to have gone on, once, when %s", async (_what, jobs) => {
    const { answer, told, wentOn, log } = await askAboutRoundOfThird();
    await answer(jobsWait("unit"), lookTells("unit"));
    for (let time = 0; time < 2; time++) expect(await answer(jobs, lookTells("unit"))).toEqual([]);
    expect(await log()).toStrictEqual([told(UNIT), wentOn]);
  });

  it("says that the round went on when its stuck job started and ended between two readings, though another one waits", async () => {
    const { answer, told, wentOn, log } = await askAboutRoundOfThird();
    await answer(jobsWait("unit", "lint"), lookTells("unit"));
    expect(await answer(jobsWait("lint"), lookTells("lint"))).toEqual([]);
    expect(await answer(jobsWait("lint"), lookTells("lint"))).toEqual(["lint"]);
    expect(await log()).toStrictEqual([told(UNIT), wentOn, told(LINT)]);
  });

  it.each([
    ["its new run waits", jobsWait("new run"), lookTells()],
    ["the forge lists none of its jobs", NOT_LISTED, lookTells()],
    ["the forge cannot be read", jobsWait("unit"), COULD_NOT_SAY],
  ])("is still told stuck while %s, and no job is run again", async (_what, jobs, look) => {
    const { answer, log } = await askAboutRoundOfThird();
    await answer(jobsWait("unit"), lookTells("unit"));
    const named =
      jobs.kind === "job_waits" ? ({ ...jobs, waiting: [{ id: "next", name: UNIT }] } as const) : jobs;
    expect(await answer(named, look)).toEqual([]);
    expect(await log()).toHaveLength(1);
  });
});

describe("a round that its stream no longer waits for", () => {
  it.each([
    ["was never told stuck", []],
    ["was told stuck", ["unit"]],
  ])("has nothing recorded and no job run again when it %s", async (_was, stuckBefore) => {
    const { app, answer, log } = await askAboutRoundOfThird();
    await answer(jobsWait("unit"), lookTells(...stuckBefore));
    expect(await log()).toHaveLength(stuckBefore.length);
    await giveCommand(app, third, { type: "CancelStream" });
    expect(await answer(jobsWait("unit"), lookTells("unit"))).toEqual([]);
    expect(await answer(jobsRun(1), lookTells())).toEqual([]);
    expect(await log()).toHaveLength(stuckBefore.length);
  });
});

describe("the work told to stop once the look was taken", () => {
  it.each([
    ["not told yet", []],
    ["told already", ["unit"]],
  ])(
    "gives the question up when boros closes, with nothing recorded, of a round %s",
    async (_was, before) => {
      const { answer, log } = await askAboutRoundOfThird();
      await answer(jobsWait("unit"), lookTells(...before));
      const closing = new Closing();
      const duringLook = async () => closing.beginClosing();
      const given = answer(jobsWait("unit"), lookTells("unit"), { closing, duringLook });
      await expect(given).rejects.toBeInstanceOf(WaitGivenUp);
      expect(await log()).toHaveLength(before.length);
    },
  );

  it("gives the question up when the project is paused, and records once the pause is lifted", async () => {
    const { app, answer, told, log } = await askAboutRoundOfThird();
    const duringLook = () => pauseOn(app, ON_SHOP);
    const given = answer(jobsWait("unit"), lookTells("unit"), { closing: new Closing(), duringLook });
    await expect(given).rejects.toBeInstanceOf(WaitGivenUp);
    expect(await log()).toEqual([]);
    await liftPauseOn(app, ON_SHOP);
    expect(await answer(jobsWait("unit"), lookTells("unit"))).toEqual(["unit"]);
    expect(await log()).toStrictEqual([told(UNIT)]);
  });
});
