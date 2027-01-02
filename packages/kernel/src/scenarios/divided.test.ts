import { describe, expect, it } from "vitest";
import { decide, type Rejection } from "../decide/decide.ts";
import { countStepsOfPartsWhenDivided } from "../decide/decide-planning.ts";
import { evolve } from "../evolve/evolve.ts";
import { PartOfRequestSchema } from "../plan/part.ts";
import { MAX_STEPS, type Plan } from "../plan/plan.ts";
import { NO_USAGE } from "../plan/run.ts";
import { type Policy, PolicySchema } from "../policy/policy.ts";
import type { Held } from "../policy/request.ts";
import { isOpen } from "../scheduling/open.ts";
import { selectStartable } from "../scheduling/schedule.ts";
import { EffectIdSchema, StreamIdSchema } from "../shared/ids.ts";
import type { StreamCommand } from "../state/commands.ts";
import { type StreamEvent, StreamEventSchema } from "../state/events.ts";
import { ABSENT, isInFlight, isOver, isUnfinished, type StreamState, wantsPlace } from "../state/state.ts";
import { TEST_POLICY } from "../testing/arbitraries.ts";
import { fullPlanOf } from "../testing/limits.ts";
import {
  cancel,
  effectsOfTurn,
  FORECAST_OF_TEST_POLICY,
  gaveUp,
  ONE_STEP,
  plannedAs,
  SEALED,
  start,
  stoppedPlan,
  TWO_STEPS,
  told,
} from "../testing/telling.ts";
import { trunkComparedAt } from "../testing/trunk-comparisons.ts";
import { answers, apply, DIAGNOSIS, instantAt, usageAt } from "../testing/walk.ts";

const INTENT = "Sell books.";
const ASSUMPTIONS = ["Prices are in cents."];
const ownStream = StreamIdSchema.parse("sell-books");
const streamNames = { ownStream, existingStreams: new Set([ownStream]) };

function limitedTo(maxStepsPerStream: number | undefined, policy: Policy = TEST_POLICY): Held {
  return { ...PolicySchema.parse({ ...policy, maxStepsPerStream }), streamNames };
}

const brought = (limits: Held, plan: Plan, more: object = {}) =>
  apply(ABSENT, { type: "PlanStream", intent: INTENT, plan, ...more }, limits);

const planning = (limits: Held): StreamState =>
  told(limits, apply(ABSENT, { type: "OpenStream", intent: INTENT }, limits).after, start).after;

const WAYS_TO_A_PLAN = [
  {
    way: "that a planner wrote",
    plannedIn: (limits: Held, plan: Plan) => told(limits, planning(limits), plannedAs(plan, ASSUMPTIONS)),
    alsoRecorded: { assumptions: ASSUMPTIONS, usage: usageAt(1) },
  },
  {
    way: "that a request brought",
    plannedIn: (limits: Held, plan: Plan) => brought(limits, plan),
    alsoRecorded: {},
  },
];

const plannedAsToday = (plan: Plan, alsoRecorded: object) => ({
  type: "StreamPlanned",
  intent: INTENT,
  plan,
  ...alsoRecorded,
  forecast: FORECAST_OF_TEST_POLICY,
});

const divided = brought(limitedTo(1), TWO_STEPS).after;

describe.each(WAYS_TO_A_PLAN)("a plan $way", ({ plannedIn, alsoRecorded }) => {
  it.each([
    { what: "at the limit of the policy", limit: 2, steps: 2 },
    { what: "under the limit of the policy", limit: 3, steps: 2 },
    { what: "of the most steps there may be, at the highest limit", limit: MAX_STEPS, steps: MAX_STEPS },
    { what: "of the most steps there may be, with no limit", limit: undefined, steps: MAX_STEPS },
  ])("is carried as one stream when it is $what", ({ limit, steps }) => {
    const plan = fullPlanOf(steps);
    const { events, after } = plannedIn(limitedTo(limit), plan);
    expect(events).toStrictEqual([plannedAsToday(plan, alsoRecorded)]);
    expect(after).toMatchObject({ status: "ready", plan });
  });

  it.each([
    { steps: 3, limit: 2, stepsOfParts: [2, 1] },
    { steps: 4, limit: 2, stepsOfParts: [2, 2] },
    { steps: 5, limit: 2, stepsOfParts: [2, 2, 1] },
    { steps: 3, limit: 1, stepsOfParts: [1, 1, 1] },
    { steps: MAX_STEPS, limit: MAX_STEPS - 1, stepsOfParts: [19, 1] },
  ])(
    "ends its stream as divided, $steps steps under a limit of $limit into parts of $stepsOfParts",
    ({ steps, limit, stepsOfParts }) => {
      const plan = fullPlanOf(steps);
      const turn = plannedIn(limitedTo(limit), plan);
      const parts = ["sell-books-1", "sell-books-2", "sell-books-3"].slice(0, stepsOfParts.length);
      expect(turn.events).toStrictEqual([
        plannedAsToday(plan, alsoRecorded),
        { type: "StreamDivided", parts, stepsOfParts },
      ]);
      for (const event of turn.events) expect(StreamEventSchema.parse(event)).toStrictEqual(event);
      expect(turn.after).toStrictEqual({ status: "divided", parts });
      expect(effectsOfTurn(turn)).toEqual([]);
    },
  );

  it("gives its parts other names when one is taken", () => {
    const taken = { ownStream, existingStreams: new Set([StreamIdSchema.parse("sell-books-2")]) };
    const { after } = plannedIn({ ...limitedTo(1), streamNames: taken }, TWO_STEPS);
    expect(after).toStrictEqual({ status: "divided", parts: ["sell-books-2-1", "sell-books-2-2"] });
  });

  it("is carried as one stream over the limit too, when the decision was handed no names", () => {
    const { streamNames: _, ...withoutNames } = limitedTo(1);
    const { events, after } = plannedIn(withoutNames, TWO_STEPS);
    expect(events).toStrictEqual([plannedAsToday(TWO_STEPS, alsoRecorded)]);
    expect(after.status).toBe("ready");
  });
});

describe("what is never divided", () => {
  it("is an opening that is itself a part, however many steps it has", () => {
    const part = PartOfRequestSchema.parse({ original: "sell-books", number: 2, count: 3 });
    const { events, after } = brought(limitedTo(1), TWO_STEPS, { part });
    expect(events.map(({ type }) => type)).toEqual(["StreamPlanned"]);
    expect(after).toMatchObject({ status: "ready", part });
  });

  it("is a planning that was told to stop: it ends parked as cancelled, whatever plan it brings", () => {
    const limits = limitedTo(1);
    const stopping = told(limits, planning(limits), cancel).after;
    expect(stopping.status).toBe("stopping");
    for (const lastWord of [plannedAs(TWO_STEPS), stoppedPlan]) {
      const { events, after } = told(limits, stopping, lastWord);
      expect(events.map(({ type }) => type)).toEqual(["WorkStopped", "StreamParked"]);
      expect(after).toMatchObject({ status: "parked", reason: "cancelled" });
    }
  });

  it("is a new plan of what is left of a stream that had its plan", () => {
    const limits = limitedTo(1, PolicySchema.parse({ ...TEST_POLICY, maxAttemptsPerStep: 1 }));
    const replanning = told(limits, brought(limits, ONE_STEP).after, start, gaveUp).after;
    expect(replanning.status).toBe("replanning");
    const { command, events, after } = told(limits, replanning, plannedAs(TWO_STEPS));
    expect(countStepsOfPartsWhenDivided(replanning, command, limits)).toBeUndefined();
    expect(events.map(({ type }) => type)).toEqual(["StreamReplanned"]);
    expect(after.status).toBe("ready");
  });
});

const usage = NO_USAGE;
const ask = 1;
const ofRound = { ask, purpose: "change", round: EffectIdSchema.parse("effect-7") } as const;
type RefusedWhenDivided = Exclude<
  StreamCommand["type"],
  "RecordProcessesEnded" | "RecordWorkStartLost" | "SayUrgency"
>;
const EVERY_COMMAND: { readonly [Type in RefusedWhenDivided]: Extract<StreamCommand, { type: Type }> } = {
  OpenStream: { type: "OpenStream", intent: INTENT },
  PlanStream: { type: "PlanStream", intent: INTENT, plan: TWO_STEPS },
  StartWork: { type: "StartWork" },
  AfterEnded: { type: "AfterEnded", cameAfter: ownStream, how: "parked" },
  ReplaceAfter: { type: "ReplaceAfter", replaced: ownStream, replacement: ownStream },
  ReportPlan: { type: "ReportPlan", ask, usage, outcome: { kind: "failed", why: "nothing" } },
  ReportRun: { type: "ReportRun", ask, usage, outcome: { kind: "succeeded", summary: "done" } },
  ReportDiagnosis: { type: "ReportDiagnosis", ask, usage, outcome: { kind: "diagnosed", ...DIAGNOSIS } },
  ReportAnalysis: { type: "ReportAnalysis", ask, usage, outcome: { kind: "end", why: "nothing is left" } },
  ReportGates: { type: "ReportGates", ask, outcome: { kind: "passed" } },
  ReportLocalGatesPassed: { type: "ReportLocalGatesPassed", ask },
  ReportSeal: { type: "ReportSeal", ask, commit: SEALED },
  ReportChange: { type: "ReportChange", ask, change: { paths: ["README.md"], lines: 1 } },
  ReportReview: { type: "ReportReview", ask, usage, outcome: { kind: "approved" } },
  ReportIntegration: { type: "ReportIntegration", ask, outcome: { kind: "merged", commit: SEALED } },
  ReportEffectFailure: { type: "ReportEffectFailure", ask, why: "the adapter failed" },
  RecordChecksSent: { type: "RecordChecksSent", ...ofRound, commit: SEALED },
  RecordChecksToldStuck: {
    type: "RecordChecksToldStuck",
    ...ofRound,
    commit: SEALED,
    stuckJobs: ["verify"],
    jobsWaiting: 1,
    jobsRunning: 0,
  },
  RecordStuckChecksWentOn: { type: "RecordStuckChecksWentOn", ...ofRound },
  CancelStream: { type: "CancelStream" },
  ResumeStream: { type: "ResumeStream" },
  AuthorizeStream: { type: "AuthorizeStream" },
  GivePlace: { type: "GivePlace" },
  RecordChange: { type: "RecordChange", record: { address: "https://forge.test/shop/pull/7" } },
  RecordTrunkCompared: trunkComparedAt(0),
  ReportTrunkTouchesWork: { type: "ReportTrunkTouchesWork", ask },
  ReportTrunk: { type: "ReportTrunk", commit: SEALED, reading: 1, outcome: { kind: "passed" } },
};

function whyRefused(command: StreamCommand): Rejection["reason"] {
  if ("ask" in command) return "stale_report";
  const opens = command.type === "OpenStream" || command.type === "PlanStream";
  return opens ? "already_planned" : "unexpected_command";
}

describe("a stream that is divided", () => {
  it.each(Object.values(EVERY_COMMAND))("refuses $type", (command) => {
    expect(divided.status).toBe("divided");
    expect(decide(divided, command, limitedTo(1))).toStrictEqual({
      ok: false,
      refusal: { reason: whyRefused(command), status: "divided" },
    });
  });

  it("is over: it is not open, holds no place, waits for no answer and is never started", () => {
    const now = instantAt(0);
    expect(isOver(divided)).toBe(true);
    expect(isOpen(divided)).toBe(false);
    expect([isUnfinished(divided), isInFlight(divided), wantsPlace(divided, now)]).toEqual([
      false,
      false,
      false,
    ]);
    expect(answers(divided, 0)).toEqual([]);
    expect(selectStartable([{ id: ownStream, state: divided }], TEST_POLICY, now)).toEqual([]);
  });

  it("comes only of a stream that has its plan and has not started: after any other, its log cannot follow", () => {
    const event: StreamEvent = StreamEventSchema.parse({ type: "StreamDivided", parts: ["a-1", "a-2"] });
    const running = told(TEST_POLICY, brought(limitedTo(undefined), ONE_STEP).after, start).after;
    for (const state of [ABSENT, planning(limitedTo(1)), running, divided]) {
      expect(evolve(state, event)).toStrictEqual({
        status: "inconsistent",
        event: "StreamDivided",
        previous: state.status,
      });
    }
  });
});

describe("the event that says a stream was divided", () => {
  const read = (parts: unknown) => StreamEventSchema.safeParse({ type: "StreamDivided", parts });
  const names = (count: number) => Array.from({ length: count }, (_, index) => `sell-books-${index + 1}`);

  it("names two parts at least, and as many as the steps of the longest plan at most", () => {
    expect(read(names(1)).success).toBe(false);
    expect(read(names(2)).success).toBe(true);
    expect(read(names(MAX_STEPS)).success).toBe(true);
    expect(read(names(MAX_STEPS + 1)).success).toBe(false);
    expect(read(undefined).success).toBe(false);
  });

  it("names each part as a stream is named, and none twice", () => {
    expect(read(["sell-books-1", "sell books"]).success).toBe(false);
    expect(read(["sell-books-1", "sell-books-1"]).error?.issues.map(({ message }) => message)).toEqual([
      "two parts have one name",
    ]);
  });

  describe("and how many steps each part holds", () => {
    const three = names(3);
    const saying = (stepsOfParts: unknown) => ({ type: "StreamDivided", parts: three, stepsOfParts });

    it.each([
      { what: "counts that differ from part to part", stepsOfParts: [2, 2, 1] },
      { what: "one step for each part", stepsOfParts: [1, 1, 1] },
    ])("reads with $what", ({ stepsOfParts }) => {
      expect(StreamEventSchema.parse(saying(stepsOfParts))).toStrictEqual({
        type: "StreamDivided",
        parts: ["sell-books-1", "sell-books-2", "sell-books-3"],
        stepsOfParts,
      });
    });

    it("reads without them, as in every log written before they were said, and adds nothing", () => {
      const event = { type: "StreamDivided", parts: three };
      expect(StreamEventSchema.parse(event)).toStrictEqual(event);
    });

    it.each([
      { what: "more numbers than names", stepsOfParts: [2, 2, 1, 1] },
      { what: "fewer numbers than names", stepsOfParts: [2, 2] },
      { what: "no number", stepsOfParts: [] },
    ])("is refused with $what", ({ stepsOfParts }) => {
      const { error } = StreamEventSchema.safeParse(saying(stepsOfParts));
      expect(error?.issues.map(({ message }) => message)).toEqual([
        "the steps are not said once for each part",
      ]);
    });

    it.each([
      { what: "a part of no step", stepsOfParts: [2, 0, 1] },
      { what: "a part of less than no step", stepsOfParts: [2, -1, 1] },
      { what: "a part of half a step", stepsOfParts: [2, 1.5, 1] },
      { what: "a count that is no number", stepsOfParts: [2, "2", 1] },
    ])("is refused with $what", ({ stepsOfParts }) => {
      const { error } = StreamEventSchema.safeParse(saying(stepsOfParts));
      expect(error?.issues.map(({ path }) => path)).toEqual([["stepsOfParts", 1]]);
    });
  });
});
