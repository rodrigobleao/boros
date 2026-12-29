import { describe, expect, it } from "vitest";
import { evolve } from "../../evolve/evolve.ts";
import { MAX_SUMMARY_CHARS } from "../../plan/plan.ts";
import { StreamCommandSchema } from "../../state/commands.ts";
import { type StreamEvent, StreamEventSchema } from "../../state/events.ts";
import type { StreamState } from "../../state/state.ts";
import {
  LADDER_ENDS,
  LADDER_LIMITS,
  type LadderEnd,
  ladderEndAfter,
  movementOf,
  PLANNER_OF_LADDER,
} from "../../testing/ladder-end.ts";
import {
  analyzing,
  analyzingAtSecondStep,
  policyWithForecastOfOneDollar,
} from "../../testing/past-forecast.ts";
import {
  clashed,
  effectsOfTurn,
  letIn,
  NAMED_CHANGES,
  noPlan,
  resume,
  saidEnd,
  saidGoOn,
  saidGoOnAnew,
  saidReplan,
  saidStop,
  start,
  told,
} from "../../testing/telling.ts";
import { apply, askOf, usageAt } from "../../testing/walk.ts";

const COST = usageAt(1).costMicroUsd;
const WHY_ON = "Each round was refused on other lines.";
const WHY_STOP = "The page needs a price that the shop does not keep.";
const WHY_REPLAN = "Each step left builds what the first one built.";

const failedFor = (why: string) => ({ type: "AnalystFailed", why, usage: usageAt(1) });
const EVERY_END = Object.entries(LADDER_ENDS);
const OPEN_ENDS = EVERY_END.filter(([, { stood }]) => !("allSealed" in stood && stood.allSealed));
const COMMITTED_ENDS = EVERY_END.filter(([, { stood }]) => "allSealed" in stood && stood.allSealed);

const spentWith = ({ stood }: LadderEnd) => ("spentMicroUsd" in stood ? stood.spentMicroUsd : 0) + COST;
function expectOnlySecondAccountStartedOver(asked: StreamState, answered: StreamState): void {
  const { moved, movedSinceAnyAnalyst } = movementOf(answered);
  expect(movedSinceAnyAnalyst).toEqual({ steps: [], findings: [], checks: [], refusals: [] });
  expect(moved.steps).toContainEqual({ step: 0, title: "Add the file" });
  expect(moved).toEqual(movementOf(asked).moved);
}

describe("an analyst at the end of the ladder that says to go on", () => {
  it.each(EVERY_END)(
    "gives a stream that was %s what a resume by a person gives it, and why is kept",
    (_status, end) => {
      const { limits, asked, parkedToday } = end;
      const turn = told(limits, asked, saidGoOnAnew);
      expect(turn.events).toStrictEqual([
        { type: "AnalystSaidGoOnAtLadderEnd", why: WHY_ON, usage: usageAt(1) },
      ]);
      const byPerson = apply(parkedToday, { type: "ResumeStream" }, limits).after;
      expect(turn.after).toEqual({
        ...byPerson,
        spentMicroUsd: spentWith(end),
        ask: askOf(asked),
        movement: movementOf(turn.after),
      });
      expect(turn.after).toMatchObject({
        status: "ready",
        attempt: 1,
        step: 1,
        replans: 0,
        interrupted: false,
      });
      expectOnlySecondAccountStartedOver(asked, turn.after);
      expect(told(limits, turn.after, start).events).toMatchObject([{ type: "RunStarted", attempt: 1 }]);
    },
  );

  it("carries nothing forward that was let in, as a resume by a person does not", () => {
    const limits = { ...LADDER_LIMITS, maxAttemptsPerStep: 1 };
    const { stood, asked } = ladderEndAfter(limits, letIn(limits, NAMED_CHANGES.secret), clashed);
    expect(stood).toMatchObject({ status: "integrating", letIn: { tier: "T3" } });
    const { after } = told(limits, asked, saidGoOnAnew);
    expect(after).toMatchObject({ status: "ready", feedback: { kind: "conflict" }, letIn: undefined });
  });
});

describe("an analyst at the end of the ladder that asks for a new plan of the rest", () => {
  it.each(OPEN_ENDS)(
    "has it planned again from the step a stream that was %s is at, whatever the policy leaves",
    (_status, end) => {
      const { limits, asked, failure } = end;
      const turn = told(limits, asked, saidReplan);
      const feedback = { kind: "asked_by_analyst", why: WHY_REPLAN, ladderEndedOn: failure };
      expect(turn.events).toStrictEqual([
        { type: "AnalystSaidReplan", why: WHY_REPLAN, usage: usageAt(1) },
        { type: "ReplanningStarted", step: 1, feedback, route: PLANNER_OF_LADDER },
      ]);
      expect(turn.after).toMatchObject({
        status: "replanning",
        step: 1,
        failure: feedback,
        spentMicroUsd: spentWith(end),
        holdOfRun: undefined,
      });
      expect(effectsOfTurn(turn)).toMatchObject([{ kind: "ReplanWork", step: 1, feedback }]);
      expectOnlySecondAccountStartedOver(asked, turn.after);
      expect(told(limits, turn.after, noPlan).events.at(-1)).toMatchObject({
        type: "StreamParked",
        reason: "planning_failed",
      });
    },
  );

  it.each(COMMITTED_ENDS)("is refused when every step is sealed: a stream that was %s", (_status, end) => {
    expect(told(end.limits, end.asked, saidReplan).events).toStrictEqual([
      failedFor("Every step of the work is done and committed, so nothing is left to plan again."),
    ]);
  });
});

describe("an analyst at the end of the ladder that says to stop", () => {
  it.each(EVERY_END)(
    "parks a stream that was %s where it stood, with its sentence, and a resume does what it does today",
    (_status, end) => {
      const { limits, asked, parkedToday } = end;
      const turn = told(limits, asked, saidStop);
      expect(turn.events).toStrictEqual([
        { type: "AnalystSaidStopAtLadderEnd", why: WHY_STOP, usage: usageAt(1) },
        {
          type: "StreamParked",
          reason: "attempts_exhausted",
          detail: WHY_STOP,
          causeLiesIn: { kind: "work" },
        },
      ]);
      expect(effectsOfTurn(turn)).toEqual([{ kind: "Announce", ending: "parked" }]);
      expectOnlySecondAccountStartedOver(asked, turn.after);
      const changed = { spentMicroUsd: spentWith(end), ask: askOf(asked), movement: movementOf(turn.after) };
      expect(turn.after).toEqual({ ...parkedToday, detail: WHY_STOP, at: { ...parkedToday.at, ...changed } });
      const byPerson = apply(parkedToday, { type: "ResumeStream" }, limits).after;
      expect(told(limits, turn.after, resume).after).toEqual({ ...byPerson, ...changed });
    },
  );
});

describe("an answer to one question that is reported to the other", () => {
  const forecasts = policyWithForecastOfOneDollar();
  const ofPastForecast =
    "The answer is one to a stream that passed its forecast, and what was asked is about a step that used every rung of the ladder.";
  const ofLadderEnd =
    "The answer is one to a step that used every rung of the ladder, and what was asked is about a stream that passed its forecast.";

  it.each([
    ["a go on with a forecast", saidGoOn(9_000_000)],
    ["an end", saidEnd],
  ])("is refused at the end of the ladder: %s", (_what, answer) => {
    const { limits, asked } = LADDER_ENDS.running;
    const turn = told(limits, asked, answer);
    expect(turn.events).toStrictEqual([failedFor(ofPastForecast)]);
    expect(turn.after).toMatchObject({ status: "analyzing", question: "ladder_end" });
  });

  it.each([
    ["a go on with the attempts anew", saidGoOnAnew],
    ["a stop", saidStop],
  ])("is refused past the forecast: %s", (_what, answer) => {
    const turn = told(forecasts, analyzingAtSecondStep(forecasts), answer);
    expect(turn.events).toStrictEqual([failedFor(ofLadderEnd)]);
    expect(turn.after).toMatchObject({
      status: "analyzing",
      question: "past_forecast",
      refused: ofLadderEnd,
    });
  });

  const usage = usageAt(1);
  const forecast = { costMicroUsd: 9, basis: "analyst", streams: 0 } as const;
  const events: [StreamState, StreamEvent][] = [
    [LADDER_ENDS.running.asked, { type: "AnalystSaidGoOn", forecast, why: "yes", usage }],
    [LADDER_ENDS.running.asked, { type: "AnalystSaidEnd", why: "no", usage }],
    [analyzing(forecasts), { type: "AnalystSaidGoOnAtLadderEnd", why: "yes", usage }],
    [analyzing(forecasts), { type: "AnalystSaidStopAtLadderEnd", why: "no", usage }],
    [LADDER_ENDS.running.stood, { type: "AnalystSaidGoOnAtLadderEnd", why: "yes", usage }],
    [LADDER_ENDS.running.stood, { type: "AnalystSaidStopAtLadderEnd", why: "no", usage }],
  ];

  it.each(events)("cannot be put by a log, nor an answer where nothing was asked", (state, event) => {
    expect(evolve(state, event)).toEqual({
      status: "inconsistent",
      event: event.type,
      previous: state.status,
    });
  });
});

describe("the reason of an answer at the end of the ladder", () => {
  const usage = usageAt(1);

  it.each(["AnalystSaidGoOnAtLadderEnd", "AnalystSaidStopAtLadderEnd"])(
    "is never left out of %s, nor empty, and has at most the length of a summary",
    (type) => {
      const isRead = (why: unknown) => StreamEventSchema.safeParse({ type, why, usage }).success;
      expect([undefined, "", "x".repeat(MAX_SUMMARY_CHARS + 1)].filter(isRead)).toEqual([]);
      expect(["x", "x".repeat(MAX_SUMMARY_CHARS)].filter(isRead)).toHaveLength(2);
    },
  );

  it.each(["go_on_anew", "stop"])("is held so by the report of %s too", (kind) => {
    const report = { type: "ReportAnalysis", ask: 1, usage };
    const isRead = (why: unknown) =>
      StreamCommandSchema.safeParse({ ...report, outcome: { kind, why } }).success;
    expect([undefined, "", "x".repeat(MAX_SUMMARY_CHARS + 1)].filter(isRead)).toEqual([]);
    expect(["x", "x".repeat(MAX_SUMMARY_CHARS)].filter(isRead)).toHaveLength(2);
  });
});
