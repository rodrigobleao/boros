import { describe, expect, it } from "vitest";
import { NO_REPLAN_POLICY, TEST_POLICY } from "../../testing/arbitraries.ts";
import {
  cancel,
  noPlan,
  ONE_STEP,
  passed,
  pastLimit,
  planned,
  plannedAs,
  ran,
  refusedForGood,
  resume,
  saidStop,
  sealed,
  start,
  told,
} from "../../testing/telling.ts";
import { instantAt } from "../../testing/walk.ts";
import { NO_USAGE } from "../run.ts";

const IN_COMMANDS = pastLimit(51);
const RUNNING = told(TEST_POLICY, planned(), start).after;

const putOff = {
  type: "ReportRun",
  ask: 0,
  outcome: { kind: "postponed", until: instantAt(5), why: "out of quota" },
  usage: NO_USAGE,
};
const adapterFailed = { type: "ReportEffectFailure", ask: 0, why: "the disk was full" };

describe("the mark of a run past its limit", () => {
  it.each([
    ["a gate refused the work of the run between them", [ran, ...refusedForGood, start]],
    ["the runtime was out of quota", [putOff, start]],
    ["the stream was parked for something passing and taken up again", [adapterFailed, resume, start]],
    ["the stream was cancelled and taken up again", [cancel, IN_COMMANDS, resume, start]],
    ["a run between them had no turn", [{ ...ran, outcome: { kind: "failed", why: "" } }, start]],
  ])("is kept until the second one, which leads to a new plan, when %s", (_, between) => {
    const goesOn = told(TEST_POLICY, RUNNING, IN_COMMANDS, start).after;
    const state = told(TEST_POLICY, goesOn, ...between).after;
    expect(state).toMatchObject({ status: "running" });
    expect(told(TEST_POLICY, state, IN_COMMANDS).after).toMatchObject({ status: "replanning" });
  });

  it.each([
    ["the step is sealed", [ran, passed, sealed]],
    ["the stream is planned again", [IN_COMMANDS, plannedAs(ONE_STEP)]],
    ["a parked stream is given every rung anew", [IN_COMMANDS, noPlan, saidStop, resume]],
  ])("is forgotten when %s, so the next run past the limit goes on", (_, commands) => {
    const ready = told(TEST_POLICY, RUNNING, IN_COMMANDS, start, ...commands).after;
    const first = told(TEST_POLICY, ready, start, IN_COMMANDS);
    expect(first.events).toMatchObject([
      { type: "RunPastLimit", attempt: 1 },
      { type: "StepRetryGranted", attempt: 1, rescue: false, clean: false, newSession: false },
    ]);
  });

  it("is forgotten when the last step is sealed, so a repair past the limit goes on", () => {
    const limits = NO_REPLAN_POLICY;
    const state = told(limits, planned(limits, ONE_STEP), start, IN_COMMANDS, start, ran, passed, sealed);
    expect(state.after).toMatchObject({ status: "assessing", passedTimeLimit: false });
  });
});
