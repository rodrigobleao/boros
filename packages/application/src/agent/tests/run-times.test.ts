import { InstantSchema, MS_PER_MINUTE, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { describeWhatFitsOneRun } from "../../briefs/run-times-told.ts";
import { handClock } from "../../testing/clocks.ts";
import { TEST_PROJECT } from "../../testing/projects.ts";
import {
  endOfRun,
  NO_RUN_IN_THE_LOG,
  storeWith,
  streamWhoseRunEnded,
  toldOfOneRun,
} from "../../testing/run-times.ts";
import { historyOfBodies, refused } from "../../testing/stored.ts";
import { RecordedTroubles } from "../../testing/troubles.ts";
import { spoil, WHY_TOO_LONG } from "../../testing/unreadable.ts";
import { measureRunTimes, readRunTimesOfProject } from "../run-times.ts";

const LIMIT_MS = 45 * MS_PER_MINUTE;
const SINCE = InstantSchema.parse(1_000_000);

type Ended = readonly [type: string, durationMs: number, endedAt?: number];

function measured(...ends: readonly Ended[]) {
  const histories = ends.map(([type, durationMs, endedAt = SINCE], index) =>
    streamWhoseRunEnded(`stream-${index}`, endedAt, endOfRun(type, { durationMs })),
  );
  return measureRunTimes(histories, LIMIT_MS, SINCE);
}

describe("how long the runs of steps took, as the logs of their streams tell it", () => {
  it("counts each way in which a run ends after its agent worked", () => {
    const ways = ["RunSucceeded", "RunFailed", "RunOutOfReach", "RunBlockedOutside", "RunPastLimit"];
    for (const type of ways) {
      expect(measured([type, 60_000])).toEqual({
        limitMs: LIMIT_MS,
        runs: 1,
        medianMs: 60_000,
        runsHeldAgainstLimit: 1,
        runsPastLimit: type === "RunPastLimit" ? 1 : 0,
      });
    }
  });

  it("leaves out a run without a turn and one put off", () => {
    expect(measured(["RunWithoutTurn", 60_000], ["RunPostponed", 60_000]).runs).toBe(0);
  });

  it("leaves out a setup that could not run, a run whose request was called invalid, and every session that is no run of a step", () => {
    const usage = { ...endOfRun("RunFailed").usage, durationMs: LIMIT_MS };
    const history = historyOfBodies("other-sessions", [
      [SINCE, { type: "PlanningFailed", why: "No plan.", usage }],
      [SINCE, { type: "SetupCouldNotRun", step: 0, attempt: 1, gate: "install", detail: "no" }],
      [SINCE, { type: "RequestCalledInvalid", work: "run", step: 0, attempt: 1, why: "No text.", usage }],
      [SINCE, refused("tests")],
      [SINCE, { type: "DiagnosisFailed", step: 0, why: "No cause.", usage }],
      [SINCE, { type: "ReplanningFailed", why: "No plan.", usage }],
      [SINCE, { type: "ReviewFailed", round: 1, why: "No verdict.", usage }],
    ]);
    expect(measureRunTimes([history], LIMIT_MS, SINCE)).toMatchObject({ runs: 0, medianMs: undefined });
  });

  it("takes the middle duration of an odd number of runs, and between the two in the middle of an even one", () => {
    const [short, middle, long] = [
      ["RunSucceeded", 1_000],
      ["RunFailed", 4_000],
      ["RunSucceeded", 90_000],
    ] as const;
    expect(measured(long, short, middle).medianMs).toBe(4_000);
    expect(measured(long, short, middle, ["RunSucceeded", 6_000]).medianMs).toBe(5_000);
  });

  it("holds that a run passed the limit from exactly the limit on, also one that an older log says failed", () => {
    expect(
      measured(["RunFailed", LIMIT_MS - 1], ["RunFailed", LIMIT_MS], ["RunFailed", LIMIT_MS + 1]),
    ).toMatchObject({ runs: 3, runsHeldAgainstLimit: 3, runsPastLimit: 2 });
  });

  it("holds that a run stopped for its limit passed it, though it is shorter than the limit of today", () => {
    expect(measured(["RunPastLimit", LIMIT_MS - 1])).toMatchObject({
      runsHeldAgainstLimit: 1,
      runsPastLimit: 1,
    });
  });

  it("keeps a run of no known duration out of the median, and in the share only when its limit stopped it", () => {
    expect(measured(["RunFailed", 0], ["RunPastLimit", 0], ["RunSucceeded", 8_000])).toEqual({
      limitMs: LIMIT_MS,
      runs: 3,
      medianMs: 8_000,
      runsHeldAgainstLimit: 2,
      runsPastLimit: 1,
    });
  });

  it("knows the duration of a run whose counts are not known", () => {
    const end = endOfRun("RunPastLimit", { durationMs: LIMIT_MS, turns: 0, notKnown: true });
    const history = streamWhoseRunEnded("cut-short", SINCE, end);
    expect(measureRunTimes([history], LIMIT_MS, SINCE).medianMs).toBe(LIMIT_MS);
  });

  it("counts a run from the first instant of the window on, and every run of one stream", () => {
    const before = SINCE - 1;
    expect(measured(["RunSucceeded", 1_000, before], ["RunSucceeded", 3_000, SINCE])).toMatchObject({
      runs: 1,
      medianMs: 3_000,
    });
    const history = historyOfBodies("two-runs", [
      [before, endOfRun("RunFailed", { durationMs: 1_000 })],
      [SINCE, endOfRun("RunFailed", { durationMs: 2_000 })],
      [SINCE + 1, endOfRun("RunSucceeded", { durationMs: 4_000 })],
    ]);
    expect(measureRunTimes([history], LIMIT_MS, SINCE)).toMatchObject({ runs: 2, medianMs: 3_000 });
  });
});

describe("the reading of how long the runs of a project took", () => {
  it("goes on past a stream whose log cannot be read, and tells which and why", async () => {
    const store = await storeWith(
      ...["readable", "spoiled"].map((name) =>
        streamWhoseRunEnded(name, SINCE, endOfRun("RunSucceeded", { durationMs: 60_000 })),
      ),
    );
    await spoil(store, StreamIdSchema.parse("spoiled"));
    const troubles = new RecordedTroubles();
    const app = { store, troubles, clock: handClock(SINCE) };

    const read = await readRunTimesOfProject(app, TEST_PROJECT, { costUsd: 1, timeoutMs: LIMIT_MS });

    expect(read).toMatchObject({ limitMs: LIMIT_MS, runs: 1, medianMs: 60_000 });
    expect(troubles.told).toEqual([
      {
        about: "the log of the stream spoiled",
        wrong: [`The event 5 of the stream spoiled cannot be read. ${WHY_TOO_LONG}`],
      },
    ]);
  });
});

describe("what a planner is told of the time of one run", () => {
  const told = (runs: number, medianMs: number | undefined, passed: number, held: number) =>
    describeWhatFitsOneRun({
      limitMs: LIMIT_MS,
      runs,
      medianMs,
      runsHeldAgainstLimit: held,
      runsPastLimit: passed,
    });

  it("is the limit, how many runs there were, their median and the share that passed the limit", () => {
    expect(told(12, 23.4 * MS_PER_MINUTE, 3, 11)).toBe(
      toldOfOneRun(
        "45 minutes",
        "Runs of steps that ended in this project in the last 7 days: 12. As far as it is known how long they took, their median is 23 minutes, and 27% passed the time limit (3 of 11).",
      ),
    );
  });

  it("names no median when the duration of no run is known", () => {
    expect(told(2, undefined, 1, 1)).toBe(
      toldOfOneRun(
        "45 minutes",
        "Runs of steps that ended in this project in the last 7 days: 2. As far as it is known how long they took, 100% passed the time limit (1 of 1).",
      ),
    );
  });

  it("is the limit alone when there was no run, or when nothing is known of how long any took", () => {
    expect(describeWhatFitsOneRun(NO_RUN_IN_THE_LOG)).toBe(toldOfOneRun("30 minutes"));
    expect(told(2, undefined, 0, 0)).toBe(toldOfOneRun("45 minutes"));
  });
});
