import { describe, expect, it } from "vitest";
import { type Policy, PolicySchema } from "../../policy/policy.ts";
import { TEST_POLICY } from "../../testing/arbitraries.ts";
import { costingMicroUsd } from "../../testing/past-forecast.ts";
import {
  effectsOfTurn,
  noAnalysis,
  noPlan,
  ONE_STEP,
  outOfReach,
  passed,
  pastLimit,
  planned,
  plannedAs,
  ran,
  refusedForGood,
  rejected,
  resume,
  reviewing,
  saidStop,
  sealed,
  start,
  TWO_STEPS,
  told,
} from "../../testing/telling.ts";
import { commitNumber } from "../../testing/walk.ts";
import { NO_USAGE } from "../run.ts";
import type { StreamState } from "../state.ts";

const strongest = { runtime: "claude", model: "the-strongest" };
const another = { runtime: "claude", model: "another" };
const planner = { runtime: "claude", model: "the-planner" };

const EVERY_RUNG = PolicySchema.parse({
  ...TEST_POLICY,
  maxAttemptsPerStep: 3,
  routes: {
    ...TEST_POLICY.routes,
    diagnose: strongest,
    rescue: strongest,
    compete: [another],
    plan: planner,
  },
});
const EVERY_RUNG_BUT_REPLAN = PolicySchema.parse({ ...EVERY_RUNG, replan: { times: 0 } });

const WHY = "the run passed its time limit of 60 minutes";
const IN_COMMANDS = pastLimit(51);
const IN_THE_MODEL = pastLimit(50);
const NOT_KNOWN = pastLimit();

const goingTo = (timeWentTo: string) => ({ kind: "past_limit", why: WHY, timeWentTo });
const questionAfter = (timeWentTo: string, route: object, step = 0) => ({
  type: "AnalystAskedAtLadderEnd",
  step,
  feedback: goingTo(timeWentTo),
  route,
});
const FOR_SPENT_TRIES = { reason: "attempts_exhausted", causeLiesIn: { kind: "work" } };
const PARKED_WITH_ITS_WORDS = { type: "StreamParked", detail: WHY, ...FOR_SPENT_TRIES };
const SAME_HANDS = { rescue: false, clean: false, newSession: false };

const running = (limits: Policy = EVERY_RUNG): StreamState => told(limits, planned(limits), start).after;
const repairing = (limits: Policy): StreamState => told(limits, reviewing(limits), rejected, start).after;

describe("where the time of a run past its limit went", () => {
  it.each([
    { commandsMs: undefined, durationMs: 100, timeWentTo: "not_known" },
    { commandsMs: 0, durationMs: 100, timeWentTo: "model" },
    { commandsMs: 50, durationMs: 100, timeWentTo: "model" },
    { commandsMs: 51, durationMs: 100, timeWentTo: "commands" },
    { commandsMs: 100, durationMs: 100, timeWentTo: "commands" },
    { commandsMs: 2, durationMs: 5, timeWentTo: "model" },
    { commandsMs: 3, durationMs: 5, timeWentTo: "commands" },
  ])("is $timeWentTo when commands took $commandsMs of $durationMs", (measured) => {
    const { commandsMs, durationMs, timeWentTo } = measured;
    const usage = { ...NO_USAGE, turns: 1, durationMs, ...(commandsMs === undefined ? {} : { commandsMs }) };
    const [event] = told(EVERY_RUNG, running(), { ...NOT_KNOWN, usage }).events;
    expect(event).toEqual({ type: "RunPastLimit", step: 0, attempt: 1, usage, why: WHY, timeWentTo });
  });

  it("is recorded with all that a run that ended says", () => {
    const report = { ...IN_COMMANDS, session: "worker", base: commitNumber(3) };
    const turn = told(EVERY_RUNG, running(), report);
    expect(turn.events[0]).toEqual({
      type: "RunPastLimit",
      step: 0,
      attempt: 1,
      usage: report.usage,
      session: "worker",
      base: commitNumber(3),
      why: WHY,
      timeWentTo: "commands",
    });
  });
});

describe("the first run of a step past its limit, with most of its time in commands", () => {
  it("goes on once in the same folder and session, with the same attempt, also at the last one", () => {
    const last = told(EVERY_RUNG, running(), ran, ...refusedForGood, start, ran, ...refusedForGood, start);
    expect(last.after).toMatchObject({ status: "running", attempt: 3, spentMicroUsd: 0 });
    const report = { ...IN_COMMANDS, session: "worker", usage: { ...IN_COMMANDS.usage, costMicroUsd: 7 } };
    const turn = told(EVERY_RUNG, last.after, report);
    const feedback = goingTo("commands");
    expect(turn.events.slice(1)).toEqual([
      { type: "StepRetryGranted", step: 0, attempt: 3, feedback, ...SAME_HANDS },
    ]);
    expect(turn.after).toMatchObject({
      status: "ready",
      attempt: 3,
      spentMicroUsd: 7,
      session: "worker",
      feedback,
      startsClean: false,
      rescued: false,
      diagnosis: undefined,
    });
    expect(effectsOfTurn(told(EVERY_RUNG, turn.after, start))).toMatchObject([
      { kind: "ExecuteRun", attempt: 3, continues: { interrupted: false, feedback, session: "worker" } },
    ]);
  });

  it("goes on in the session that the step had when its report names none", () => {
    const refused = told(EVERY_RUNG, running(), { ...ran, session: "earlier" }, ...refusedForGood, start);
    expect(told(EVERY_RUNG, refused.after, IN_COMMANDS).after).toMatchObject({ session: "earlier" });
  });

  it("goes on from the work of the rescue, which started clean, and stays with it", () => {
    const attempts = [ran, ...refusedForGood, start];
    const limits = PolicySchema.parse({
      ...EVERY_RUNG,
      maxAttemptsPerStep: 1,
      routes: { ...TEST_POLICY.routes, rescue: strongest },
    });
    const rescue = told(limits, running(limits), ...attempts).after;
    expect(rescue).toMatchObject({ status: "running", rescued: true, startsClean: true });
    const goesOn = told(limits, rescue, { ...IN_COMMANDS, session: "rescuer" }).after;
    expect(goesOn).toMatchObject({
      status: "ready",
      rescued: true,
      startsClean: false,
      session: "rescuer",
      attempt: 2,
    });
  });

  it("goes on also when no new plan is open, and when it was repairing a change whose steps are all sealed", () => {
    const [, planClosed] = told(EVERY_RUNG_BUT_REPLAN, running(EVERY_RUNG_BUT_REPLAN), IN_COMMANDS).events;
    expect(planClosed).toMatchObject({ type: "StepRetryGranted", attempt: 1, ...SAME_HANDS });
    const [, allSealed] = told(EVERY_RUNG, repairing(EVERY_RUNG), IN_COMMANDS).events;
    expect(allSealed).toMatchObject({ type: "StepRetryGranted", attempt: 1, ...SAME_HANDS });
  });

  it("leaves nothing of a run without a turn or of a fault outside behind it", () => {
    const noTurn = { ...IN_COMMANDS, usage: NO_USAGE };
    const fault = { ...outOfReach, outcome: { kind: "blocked_outside", why: "every program aborts" } };
    const before = told(EVERY_RUNG, running(), noTurn, start, fault, resume, start, noTurn, start).after;
    expect(before).toMatchObject({ runsWithoutTurnInARow: 1, faultOutside: "every program aborts" });
    const after = told(EVERY_RUNG, before, IN_COMMANDS).after;
    expect(after).toMatchObject({ status: "ready", runsWithoutTurnInARow: 0, faultOutside: undefined });
  });
});

describe("a run past its limit that does not go on", () => {
  it.each([
    ["went to the model", IN_THE_MODEL, "model"],
    ["is not known", NOT_KNOWN, "not_known"],
  ])("goes straight to a new plan, past every other rung, when its time %s", (_, report, timeWentTo) => {
    const second = told(EVERY_RUNG, running(), ran, passed, sealed, start).after;
    const turn = told(EVERY_RUNG, second, report);
    const feedback = goingTo(timeWentTo);
    expect(turn.events.slice(1)).toEqual([{ type: "ReplanningStarted", step: 1, feedback, route: planner }]);
    expect(turn.after).toMatchObject({ status: "replanning", rescued: false, diagnosis: undefined });
    expect(effectsOfTurn(turn)).toMatchObject([
      { kind: "ReplanWork", step: 1, plan: TWO_STEPS, feedback, route: planner },
    ]);
  });

  it("goes to a new plan when an earlier run of the step passed the limit, wherever the time went", () => {
    const goesOn = told(EVERY_RUNG, running(), IN_COMMANDS, start).after;
    for (const report of [IN_COMMANDS, IN_THE_MODEL, NOT_KNOWN]) {
      const turn = told(EVERY_RUNG, goesOn, report);
      expect(turn.events).toMatchObject([
        { type: "RunPastLimit", attempt: 1 },
        { type: "ReplanningStarted", step: 0 },
      ]);
    }
  });

  it("has its analyst asked when the policy plans nothing again, and when its new plans are spent", () => {
    const closed = running(EVERY_RUNG_BUT_REPLAN);
    const askedAfter = (...reports: object[]) => told(EVERY_RUNG_BUT_REPLAN, closed, ...reports).events;
    expect(askedAfter(IN_THE_MODEL).slice(1)).toEqual([questionAfter("model", strongest)]);
    expect(askedAfter(NOT_KNOWN).slice(1)).toEqual([questionAfter("not_known", strongest)]);
    const second = askedAfter(IN_COMMANDS, start, IN_COMMANDS);
    expect(second.slice(1)).toEqual([questionAfter("commands", strongest)]);

    const again = told(EVERY_RUNG, running(), IN_THE_MODEL, plannedAs(ONE_STEP), start).after;
    expect(again).toMatchObject({ status: "running", replans: 1 });
    const spent = told(EVERY_RUNG, again, IN_THE_MODEL);
    expect(spent.events.slice(1)).toEqual([questionAfter("model", strongest)]);
    const unanswered = told(EVERY_RUNG, spent.after, noAnalysis, noAnalysis, noAnalysis);
    expect(unanswered.events.slice(1)).toEqual([PARKED_WITH_ITS_WORDS]);
  });

  it("has its analyst asked when the new plan that it led to did not come, and parks the stream with both words when none can be had", () => {
    const asked = told(EVERY_RUNG, running(), IN_THE_MODEL, noPlan);
    expect(asked.events).toMatchObject([{ type: "ReplanningFailed" }, questionAfter("model", strongest)]);
    expect(told(EVERY_RUNG, asked.after, noAnalysis, noAnalysis, noAnalysis).events.slice(1)).toEqual([
      {
        ...PARKED_WITH_ITS_WORDS,
        detail: `A new plan of what was left was asked for, and none came. ${WHY}`,
      },
    ]);
  });

  it("tells the next run that the limit was passed, and not what failed before, when the parked stream is taken up", () => {
    const limits = EVERY_RUNG_BUT_REPLAN;
    const refused = told(limits, running(limits), ran, ...refusedForGood, start).after;
    expect(refused).toMatchObject({ status: "running", feedback: { kind: "gate_failed" } });
    const parked = told(limits, refused, { ...IN_THE_MODEL, session: "worker" }, saidStop).after;
    expect(parked).toMatchObject({ status: "parked", reason: "attempts_exhausted" });
    const continues = { interrupted: false, feedback: goingTo("model"), session: "worker" };
    expect(effectsOfTurn(told(limits, parked, resume, start))).toMatchObject([
      { kind: "ExecuteRun", attempt: 1, continues },
    ]);
  });
});

describe("a run past its limit that was repairing a change whose steps are all sealed", () => {
  const handedToTheRescue = {
    type: "StepRetryGranted",
    step: 0,
    attempt: 2,
    rescue: true,
    clean: false,
    newSession: true,
  };

  it("goes to the rescue when its time did not go to commands, and when it is the second", () => {
    const state = repairing(EVERY_RUNG);
    expect(state).toMatchObject({ status: "running", allSealed: true, replans: 0, attempt: 1 });
    for (const reports of [[IN_THE_MODEL], [NOT_KNOWN], [IN_COMMANDS, start, IN_COMMANDS]]) {
      expect(told(EVERY_RUNG, state, ...reports).events).toMatchObject([
        { type: "RunPastLimit" },
        handedToTheRescue,
      ]);
    }
  });

  it("has its analyst asked when the rescue was used, and when the policy names none", () => {
    const rescue = told(EVERY_RUNG, repairing(EVERY_RUNG), IN_THE_MODEL, start).after;
    expect(rescue).toMatchObject({ status: "running", rescued: true });
    expect(told(EVERY_RUNG, rescue, IN_COMMANDS).events.slice(1)).toEqual([
      questionAfter("commands", strongest),
    ]);
    expect(told(TEST_POLICY, repairing(TEST_POLICY), IN_THE_MODEL).events.slice(1)).toEqual([
      questionAfter("model", TEST_POLICY.routes.implement),
    ]);
  });
});

describe("the forecast of a stream whose run passed its limit", () => {
  const limits = PolicySchema.parse({ ...EVERY_RUNG, budget: { streamUsd: 1 } });
  const pastForecast = (report: typeof IN_COMMANDS) => costingMicroUsd(report, 1_000_001);

  it("holds back neither the new plan nor the try that goes on, and the analyst is asked before that try", () => {
    const goesOn = told(limits, running(limits), pastForecast(IN_COMMANDS));
    expect(goesOn.events).toMatchObject([{ type: "RunPastLimit" }, { type: "StepRetryGranted", attempt: 1 }]);
    expect(told(limits, goesOn.after, start).events).toMatchObject([
      { type: "AnalystAsked", spentMicroUsd: 1_000_001 },
    ]);
    expect(told(limits, running(limits), pastForecast(IN_THE_MODEL)).after).toMatchObject({
      status: "replanning",
      spentMicroUsd: 1_000_001,
    });
  });

  it("starts the try that goes on when exactly the forecast was spent", () => {
    const { after } = told(limits, running(limits), costingMicroUsd(IN_COMMANDS, 1_000_000), start);
    expect(after).toMatchObject({ status: "running", attempt: 1, spentMicroUsd: 1_000_000 });
  });
});

describe("a run past its limit whose agent had no turn", () => {
  it("stays a run without a turn, and the next one past the limit is the first of its step", () => {
    const noTurn = { ...IN_COMMANDS, usage: { ...IN_COMMANDS.usage, turns: 0 } };
    const turn = told(EVERY_RUNG, running(), noTurn);
    expect(turn.events).toEqual([
      { type: "RunWithoutTurn", step: 0, attempt: 1, usage: noTurn.usage, why: WHY },
    ]);
    expect(told(EVERY_RUNG, turn.after, start, IN_COMMANDS).after).toMatchObject({ status: "ready" });
  });

  it("is one past its limit when nobody knows how many turns it had", () => {
    const unknown = { ...IN_COMMANDS, usage: { ...IN_COMMANDS.usage, turns: 0, notKnown: true } };
    expect(told(EVERY_RUNG, running(), unknown).events[0]).toMatchObject({ type: "RunPastLimit" });
  });
});
