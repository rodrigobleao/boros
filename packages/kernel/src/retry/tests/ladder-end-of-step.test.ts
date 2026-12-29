import { describe, expect, it } from "vitest";
import { PlanSchema } from "../../plan/plan.ts";
import {
  atSecondStep,
  DIAGNOSER_ROUTE,
  movementOf,
  PLANNER_OF_LADDER,
  policyOfLadder,
} from "../../testing/ladder-end.ts";
import {
  effectsOfTurn,
  gaveUp,
  noAnalysis,
  noDiagnosis,
  noPlan,
  ONE_STEP,
  pastLimit,
  planned,
  plannedAs,
  ran,
  refusedAtOnceBy,
  resume,
  saidGoOnAnew,
  saidReplan,
  saidStop,
  start,
  TWO_STEPS,
  told,
} from "../../testing/telling.ts";
import { askOf, type Turn, usageAt } from "../../testing/walk.ts";

const WORDS_OF_RUN = "it does not build";
const WORDS_OF_LIMIT = "the run passed its time limit of 60 minutes";
const NO_NEW_PLAN = "A new plan of what was left was asked for, and none came.";
const NOTHING_MOVED =
  "Nothing moved since the last answer of an analyst that was taken, or since the work was planned when there was none, so the work may not go on as it is planned.";
const WORDS_OF_GATE = "The gate tests failed.";
const GAVE_UP = { kind: "run_failed", why: WORDS_OF_RUN };
const GATE_REFUSED = { kind: "gate_failed", gate: "tests", detail: "1 failed" };
const PAST_LIMIT = { kind: "past_limit", why: WORDS_OF_LIMIT, timeWentTo: "model" };
const NEW_STEPS = PlanSchema.parse([
  { title: "Call the file", instructions: "Only the call." },
  { title: "Test the call", instructions: "Only the test." },
]);

const ONE_TRY = policyOfLadder({ maxAttemptsPerStep: 1 });
const WITH_DIAGNOSIS = policyOfLadder({ maxAttemptsPerStep: 1 }, { diagnose: DIAGNOSER_ROUTE });
const WITH_NEW_PLAN = policyOfLadder({ maxAttemptsPerStep: 1, replan: { times: 1 } });

const tookTooLong = pastLimit(50);
const givesUpOnce = [start, gaveUp];
const passesLimitOnce = [start, tookTooLong];
const refusedOnce = [start, ran, refusedAtOnceBy("tests")];

const ENDS = [
  {
    what: "the run that gave up",
    limits: ONE_TRY,
    told: givesUpOnce,
    first: "RunFailed",
    feedback: GAVE_UP,
    words: WORDS_OF_RUN,
    replans: 0,
  },
  {
    what: "the run past its limit",
    limits: ONE_TRY,
    told: passesLimitOnce,
    first: "RunPastLimit",
    feedback: PAST_LIMIT,
    words: WORDS_OF_LIMIT,
    replans: 0,
  },
  {
    what: "a diagnosis of the run that gave up",
    limits: WITH_DIAGNOSIS,
    told: [...givesUpOnce, noDiagnosis],
    first: "DiagnosisFailed",
    feedback: GAVE_UP,
    words: WORDS_OF_RUN,
    replans: 0,
  },
  {
    what: "the run that gave up on the one new plan of the ladder",
    limits: WITH_NEW_PLAN,
    told: [...givesUpOnce, plannedAs(ONE_STEP), ...givesUpOnce],
    first: "RunFailed",
    feedback: GAVE_UP,
    words: WORDS_OF_RUN,
    replans: 1,
  },
  {
    what: "a new plan that did not come once a run gave up",
    limits: WITH_NEW_PLAN,
    told: [...givesUpOnce, noPlan],
    first: "ReplanningFailed",
    feedback: GAVE_UP,
    words: `${NO_NEW_PLAN} ${WORDS_OF_RUN}`,
    replans: 1,
  },
  {
    what: "a new plan that did not come once a run passed its limit",
    limits: WITH_NEW_PLAN,
    told: [...passesLimitOnce, noPlan],
    first: "ReplanningFailed",
    feedback: PAST_LIMIT,
    words: `${NO_NEW_PLAN} ${WORDS_OF_LIMIT}`,
    replans: 1,
  },
  {
    what: "the gates that refused it",
    limits: ONE_TRY,
    told: refusedOnce,
    first: "GatesFailed",
    feedback: GATE_REFUSED,
    words: WORDS_OF_GATE,
    replans: 0,
  },
  {
    what: "a diagnosis of what its gates refused",
    limits: WITH_DIAGNOSIS,
    told: [...refusedOnce, noDiagnosis],
    first: "DiagnosisFailed",
    feedback: GATE_REFUSED,
    words: WORDS_OF_GATE,
    replans: 0,
  },
  {
    what: "a new plan that did not come once its gates refused it",
    limits: WITH_NEW_PLAN,
    told: [...refusedOnce, noPlan],
    first: "ReplanningFailed",
    feedback: GATE_REFUSED,
    words: `${NO_NEW_PLAN} ${WORDS_OF_GATE}`,
    replans: 1,
  },
].map((end) => ({ ...end, asked: told(end.limits, atSecondStep(end.limits), ...end.told) }));

const typesOf = ({ events }: Turn) => events.map(({ type }) => type);

describe("a step with no rung of the ladder left", () => {
  it.each(ENDS)(
    "has its analyst asked instead of being parked, after $what",
    ({ limits, asked, first, feedback }) => {
      const route = limits === WITH_DIAGNOSIS ? DIAGNOSER_ROUTE : PLANNER_OF_LADDER;
      expect(typesOf(asked)).toEqual([first, "AnalystAskedAtLadderEnd"]);
      expect(asked.events[1]).toStrictEqual({ type: "AnalystAskedAtLadderEnd", step: 1, feedback, route });
      expect(effectsOfTurn(asked)).toMatchObject([
        { kind: "AnalyzeLadderEnd", ask: askOf(asked.after), step: 1, feedback, route },
      ]);
    },
  );

  it.each(ENDS)("starts with its attempts anew when that one says to go on, after $what", (end) => {
    const goneOn = told(end.limits, end.asked.after, saidGoOnAnew);
    expect(typesOf(goneOn)).toEqual(["AnalystSaidGoOnAtLadderEnd"]);
    const anew = { status: "ready", step: 1, attempt: 1, replans: 0, passedTimeLimit: false };
    expect(goneOn.after).toMatchObject(anew);
    expect(effectsOfTurn(told(end.limits, goneOn.after, start))).toMatchObject([
      { kind: "ExecuteRun", step: 1, attempt: 1, continues: { interrupted: false, feedback: end.feedback } },
    ]);
  });

  it.each(ENDS)(
    "has new steps from the one it is at when that one asks for a new plan, with those of the ladder spent or not, after $what",
    ({ limits, asked, replans }) => {
      const replanning = told(limits, asked.after, saidReplan);
      expect(typesOf(replanning)).toEqual(["AnalystSaidReplan", "ReplanningStarted"]);
      const { after } = told(limits, replanning.after, plannedAs(NEW_STEPS));
      const [sealedStep] = TWO_STEPS;
      expect(after).toMatchObject({ status: "ready", step: 1, attempt: 1, replans });
      expect(after).toMatchObject({ plan: [sealedStep, ...NEW_STEPS] });
    },
  );

  it.each(ENDS)(
    "is parked for its planning, and asks nobody again, when the new plan that its analyst asked for does not come, after $what",
    ({ limits, asked }) => {
      expect(told(limits, asked.after, saidReplan, noPlan).events).toEqual([
        { type: "ReplanningFailed", why: "nothing", usage: usageAt(1) },
        { type: "StreamParked", reason: "planning_failed", detail: `${NO_NEW_PLAN} nothing` },
      ]);
    },
  );

  it.each(ENDS)(
    "is parked for its attempts with the sentence of its analyst when that one says stop, and goes on when taken up, after $what",
    ({ limits, asked, feedback }) => {
      const stopped = told(limits, asked.after, saidStop);
      expect(typesOf(stopped)).toEqual(["AnalystSaidStopAtLadderEnd", "StreamParked"]);
      const detail = saidStop.outcome.why;
      expect(stopped.after).toMatchObject({ status: "parked", reason: "attempts_exhausted", detail });
      const takenUp = told(limits, stopped.after, resume).after;
      expect(takenUp).toMatchObject({ status: "ready", step: 1, attempt: 1, feedback });
    },
  );

  it.each(ENDS)(
    "is parked for its attempts with the words of today when no analyst can be had, after $what",
    ({ limits, asked, words }) => {
      const notCarriedOut = { type: "ReportEffectFailure", ask: 0, why: "the disk is gone" };
      const spent = { reason: "attempts_exhausted", causeLiesIn: { kind: "work" } };
      const parked = { type: "StreamParked", detail: words, ...spent };
      expect(told(limits, asked.after, noAnalysis).events).toEqual([
        { type: "AnalystFailed", why: "nothing", usage: usageAt(1) },
        parked,
      ]);
      expect(told(limits, asked.after, notCarriedOut).events).toEqual([parked]);
    },
  );
});

describe("a step that was given the one new plan of its ladder", () => {
  it.each([
    ["did not come", [noPlan]],
    ["came and failed", [plannedAs(ONE_STEP), ...givesUpOnce]],
  ])(
    "has its analyst asked, and no other plan, once the plan of its analyst fails too: its own %s",
    (_how, own) => {
      const before = atSecondStep(WITH_NEW_PLAN);
      const ofAnalyst = [saidReplan, plannedAs(NEW_STEPS), ...givesUpOnce];
      const failed = told(WITH_NEW_PLAN, before, ...givesUpOnce, ...own, ...ofAnalyst);
      expect(typesOf(failed)).toEqual(["RunFailed", "AnalystAskedAtLadderEnd"]);
    },
  );
});

describe("a step where only runs gave up or passed their limit", () => {
  const refusal = { type: "AnalystFailed", why: NOTHING_MOVED, usage: usageAt(1) };
  const TWO_TRIES = policyOfLadder({ maxAttemptsPerStep: 2 });
  const mixed = [start, gaveUp, start, tookTooLong];
  const sinceItWasPlanned = told(TWO_TRIES, planned(TWO_TRIES, TWO_STEPS), ...mixed);
  const beforeLastAnswer = told(TWO_TRIES, atSecondStep(TWO_TRIES), ...mixed);
  const sinceLastAnswer = told(TWO_TRIES, beforeLastAnswer.after, saidGoOnAnew, ...mixed);

  it.each([
    ["since it was planned", sinceItWasPlanned],
    ["since the last answer of its analyst", sinceLastAnswer],
  ])("is not offered to go on, and may not: nothing else happened %s", (_since, asked) => {
    expect(movementOf(asked.after).movedSinceAnyAnalyst).toEqual({
      steps: [],
      findings: [],
      checks: [],
      refusals: [],
    });
    expect(effectsOfTurn(asked)).toMatchObject([{ kind: "AnalyzeLadderEnd", goOn: "nothing_moved" }]);
    const refused = told(TWO_TRIES, asked.after, saidGoOnAnew);
    expect(refused.events).toEqual([refusal]);
    expect(effectsOfTurn(refused)).toMatchObject([
      { kind: "AnalyzeLadderEnd", goOn: "nothing_moved", refused: NOTHING_MOVED },
    ]);
  });

  it("is offered to go on, and may, when a step was sealed before it", () => {
    expect(effectsOfTurn(beforeLastAnswer)).toMatchObject([
      { kind: "AnalyzeLadderEnd", goOn: "may_be_answered", moved: { refusals: [] } },
    ]);
    expect(typesOf(told(TWO_TRIES, beforeLastAnswer.after, saidGoOnAnew))).toEqual([
      "AnalystSaidGoOnAtLadderEnd",
    ]);
  });
});
