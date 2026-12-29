import { describe, expect, it } from "vitest";
import { openedWithIntentAlone, WITH_DIAGNOSIS, WITH_NEW_PLAN } from "../../testing/invalid-requests.ts";
import { LADDER_ENDS, LADDER_LIMITS } from "../../testing/ladder-end.ts";
import {
  approved,
  calledInvalid,
  cancel,
  changed,
  clashed,
  diagnosed,
  gaveUp,
  noPlan,
  noVerdict,
  ONE_STEP,
  passed,
  planned,
  plannedAs,
  ran,
  rejected,
  resume,
  reviewing,
  saidGoOnAnew,
  sealed,
  start,
  TWO_STEPS,
  told,
} from "../../testing/telling.ts";
import type { Turn } from "../../testing/walk.ts";

const invalidPlan = calledInvalid("ReportPlan");
const invalidRun = calledInvalid("ReportRun");
const invalidDiagnosis = calledInvalid("ReportDiagnosis");
const invalidAnalysis = calledInvalid("ReportAnalysis");
const invalidReview = calledInvalid("ReportReview");

function typesOf(turn: Turn): string[] {
  return turn.events.map(({ type }) => type);
}

describe("two requests that the vendor called invalid", () => {
  it.each([
    {
      sessions: "a run and the diagnosis of its step",
      limits: WITH_DIAGNOSIS,
      from: planned(WITH_DIAGNOSIS),
      commands: [start, invalidRun, start, gaveUp, start, gaveUp, invalidDiagnosis],
    },
    {
      sessions: "a diagnosis and the analyst asked after it",
      limits: WITH_DIAGNOSIS,
      from: told(WITH_DIAGNOSIS, planned(WITH_DIAGNOSIS), start, gaveUp, start, gaveUp).after,
      commands: [invalidDiagnosis, diagnosed, invalidAnalysis],
    },
    {
      sessions: "a run and the new plan that followed it",
      limits: WITH_NEW_PLAN,
      from: planned(WITH_NEW_PLAN),
      commands: [start, invalidRun, start, gaveUp, start, gaveUp, invalidPlan],
    },
    {
      sessions: "a new plan and the analyst asked when none came",
      limits: WITH_NEW_PLAN,
      from: told(WITH_NEW_PLAN, planned(WITH_NEW_PLAN), start, gaveUp, start, gaveUp).after,
      commands: [invalidPlan, noPlan, invalidAnalysis],
    },
    {
      sessions: "an analyst and the run that it let go on",
      limits: LADDER_LIMITS,
      from: LADDER_ENDS.verifying.asked,
      commands: [invalidAnalysis, saidGoOnAnew, start, invalidRun],
    },
    {
      sessions: "the run of the last step and the review of the change",
      limits: LADDER_LIMITS,
      from: planned(LADDER_LIMITS, ONE_STEP),
      commands: [start, invalidRun, start, ran, passed, sealed, changed(), invalidReview],
    },
    {
      sessions: "a review and the run that repairs what it found",
      limits: LADDER_LIMITS,
      from: reviewing(LADDER_LIMITS),
      commands: [invalidReview, rejected, start, invalidRun],
    },
    {
      sessions: "a review and, past one with no verdict, a review",
      limits: LADDER_LIMITS,
      from: reviewing(LADDER_LIMITS),
      commands: [invalidReview, noVerdict, invalidReview],
    },
    {
      sessions: "a review and the run that repairs a clash with the trunk",
      limits: LADDER_LIMITS,
      from: reviewing(LADDER_LIMITS),
      commands: [invalidReview, approved, clashed, start, invalidRun],
    },
    {
      sessions: "a planning and, past one with no plan, a planning",
      limits: LADDER_LIMITS,
      from: openedWithIntentAlone(LADDER_LIMITS),
      commands: [start, invalidPlan, start, noPlan, start, invalidPlan],
    },
  ])("stop the stream when they are of one step: $sessions", ({ limits, from, commands }) => {
    const beforeTheLast = told(limits, from, ...commands.slice(0, -1)).after;
    expect(beforeTheLast).toMatchObject({ wasRequestCalledInvalid: true });
    const last = told(limits, beforeTheLast, ...commands.slice(-1));
    expect(typesOf(last)).toEqual(["RequestCalledInvalid", "StreamParked"]);
    expect(last.after).toMatchObject({ status: "parked", reason: "vendor_refused_request" });
  });

  it.each([
    {
      apart: "the next step",
      limits: LADDER_LIMITS,
      commands: [start, invalidRun, start, ran, passed, sealed, start, invalidRun],
    },
    {
      apart: "a new plan",
      limits: WITH_NEW_PLAN,
      commands: [start, invalidRun, start, gaveUp, start, gaveUp, plannedAs(TWO_STEPS), start, invalidRun],
    },
    {
      apart: "the stream taken up again after another stop",
      limits: LADDER_LIMITS,
      commands: [start, invalidRun, cancel, resume, start, invalidRun],
    },
  ])("put it off each time when $apart is between them", ({ limits, commands }) => {
    const turn = told(limits, planned(limits), ...commands);
    expect(typesOf(turn)).toEqual(["RequestCalledInvalid"]);
    expect(turn.after).toMatchObject({ status: "ready", wasRequestCalledInvalid: true });
  });

  it("put it off each time when the first plan of the stream is between them", () => {
    const commands = [start, invalidPlan, start, plannedAs(TWO_STEPS), start, invalidRun];
    const turn = told(LADDER_LIMITS, openedWithIntentAlone(LADDER_LIMITS), ...commands);
    expect(typesOf(turn)).toEqual(["RequestCalledInvalid"]);
  });

  it("put it off each time when a planning stopped midway and taken up again is between them", () => {
    const opened = openedWithIntentAlone(LADDER_LIMITS);
    const stopped = told(LADDER_LIMITS, opened, start, invalidPlan, start, cancel, noPlan).after;
    expect(stopped).toMatchObject({ at: { status: "planning", wasRequestCalledInvalid: true } });
    const takenUp = told(LADDER_LIMITS, stopped, resume).after;
    expect(takenUp).toMatchObject({ status: "queued", wasRequestCalledInvalid: false });
    expect(typesOf(told(LADDER_LIMITS, takenUp, start, invalidPlan))).toEqual(["RequestCalledInvalid"]);
  });

  it("are asked of a stream that starts with none counted", () => {
    expect(openedWithIntentAlone(LADDER_LIMITS)).toMatchObject({ wasRequestCalledInvalid: false });
    expect(planned()).toMatchObject({ wasRequestCalledInvalid: false });
  });
});
