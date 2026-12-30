import { describe, expect, it } from "vitest";
import { NO_USAGE } from "../plan/run.ts";
import { PolicySchema } from "../policy/policy.ts";
import {
  ABSENT,
  isInFlight,
  isWaitingAfterGivingPlace,
  type StreamState,
  wantsPlace,
} from "../state/state.ts";
import { NO_REPLAN_POLICY, TEST_POLICY } from "../testing/arbitraries.ts";
import {
  cancel,
  effectsOfTurn,
  gaveUp,
  ONE_STEP,
  outOfReach,
  pastLimit,
  planned,
  ran,
  refusedForGood,
  resume,
  start,
  told,
} from "../testing/telling.ts";
import { askOf, instantAt } from "../testing/walk.ts";

const givePlace = { type: "GivePlace" };
const COST_MICRO_USD = 70_000;
const WORKED = { ...NO_USAGE, turns: 3, costMicroUsd: COST_MICRO_USD };
const BASE = "1".repeat(40);
const cutShort = {
  type: "ReportRun",
  ask: 0,
  outcome: { kind: "failed", why: "The run was stopped." },
  usage: WORKED,
  session: "cut-short",
  base: BASE,
};
const cutPastLimit = { ...cutShort, outcome: { kind: "past_limit", why: "The time ran out." } };
const cutWithoutTurn = { ...cutShort, usage: { ...NO_USAGE, costMicroUsd: 5 }, session: "never-spoke" };
const noReport = { type: "ReportEffectFailure", ask: 0, why: "The run ended without a report." };
const neverBegan = { ...noReport, agentNotBegun: true };
const setupCutShort = {
  type: "ReportRun",
  ask: 0,
  outcome: { kind: "setup_could_not_run", gate: "install", detail: "It was ended." },
  usage: NO_USAGE,
};

const limits = PolicySchema.parse({ ...TEST_POLICY, maxAttemptsPerStep: 2, maxRunsWithoutTurn: 1 });
const run = { step: 0, attempt: 1 };

const running = (from: StreamState = planned(limits)) => told(limits, from, start).after;
const giving = (from?: StreamState) => told(limits, running(from), givePlace).after;
const continuesOf = (from: StreamState) => {
  const [effect] = effectsOfTurn(told(limits, from, start));
  if (effect?.kind !== "ExecuteRun") throw new Error("The stream asked for no run.");
  return effect.continues;
};

describe("a stream whose run is under way, told to give its place", () => {
  it("says so in one event, and is still in flight under the same ask and wants its place", () => {
    const before = running();
    expect(before).toHaveProperty("isToldToGivePlace", false);
    const turn = told(limits, before, givePlace);
    expect(turn.events).toStrictEqual([{ type: "StreamGivingPlace", ...run }]);
    expect(effectsOfTurn(turn)).toEqual([]);
    expect(turn.after.status).toBe("running");
    expect(askOf(turn.after)).toBe(askOf(before));
    expect(isInFlight(turn.after)).toBe(true);
    expect(wantsPlace(turn.after, instantAt(0))).toBe(true);
    expect(isWaitingAfterGivingPlace(turn.after)).toBe(false);
  });

  it("changes nothing when it is told again", () => {
    const again = told(limits, giving(), givePlace);
    expect(again.events).toEqual([]);
    expect(again.after).toStrictEqual(giving());
  });
});

const GAVE_PLACE = told(limits, giving(), cutShort).after;
const WAITING_ON_SOMETHING_ELSE: readonly [string, StreamState][] = [
  ["does not exist", ABSENT],
  ["waits to start", planned(limits)],
  ["gave its place already", GAVE_PLACE],
  ["waits for its gates", told(limits, running(), ran).after],
  ["was told to stop", told(limits, running(), cancel).after],
  ["is parked", told(limits, planned(limits), cancel).after],
];

describe("a stream with no run under way, told to give its place", () => {
  it.each(WAITING_ON_SOMETHING_ELSE)("refuses it when it %s", (_when, state) => {
    const turn = told(limits, state, givePlace);
    expect(turn.events).toEqual([]);
    expect(turn.after).toStrictEqual(state);
    expect(isWaitingAfterGivingPlace(state)).toBe(state === GAVE_PLACE);
  });
});

describe("a run that gives its place and ends without an answer", () => {
  it.each([
    ["failed", cutShort],
    ["passed its limit", cutPastLimit],
  ])("is recorded as that alone when it %s, with its cost and its session", (_how, lastWord) => {
    const turn = told(limits, giving(), lastWord);
    expect(turn.events).toStrictEqual([
      { type: "PlaceGiven", ...run, agentBegan: true, usage: WORKED, session: "cut-short", base: BASE },
    ]);
    expect(effectsOfTurn(turn)).toEqual([]);
    expect(turn.after).toMatchObject({
      status: "ready",
      ...run,
      spentMicroUsd: COST_MICRO_USD,
      session: "cut-short",
      interrupted: true,
      feedback: undefined,
      runsWithoutTurnInARow: 0,
      passedTimeLimit: false,
    });
    expect(isWaitingAfterGivingPlace(turn.after)).toBe(true);
    expect(continuesOf(turn.after)).toEqual({ interrupted: true, session: "cut-short" });
    expect(isWaitingAfterGivingPlace(running(turn.after))).toBe(false);
  });

  it("says that nobody knows what it consumed when it left no report, and goes on in the session it had", () => {
    const had = told(limits, giving(), cutShort).after;
    const turn = told(limits, giving(had), noReport);
    expect(turn.events).toStrictEqual([
      { type: "PlaceGiven", ...run, agentBegan: true, usage: { ...NO_USAGE, notKnown: true } },
    ]);
    expect(turn.after).toMatchObject({ status: "ready", spentMicroUsd: COST_MICRO_USD, interrupted: true });
    expect(continuesOf(turn.after)).toEqual({ interrupted: true, session: "cut-short" });
  });

  it("records no session and no base that its report does not name, and keeps the route it had alone", () => {
    const { session: _session, base: _base, ...unnamed } = cutShort;
    const turn = told(limits, giving(), unnamed);
    expect(turn.events).toStrictEqual([{ type: "PlaceGiven", ...run, agentBegan: true, usage: WORKED }]);
    expect(Object(turn.after).gavePlace).toStrictEqual({ goesOnBy: { route: Object(running()).route } });
  });

  it("goes on from its folder when it had put a clash on the trunk or started clean", () => {
    const clashed = { ...Object(planned(limits)), feedback: { kind: "conflict" }, startsClean: true };
    const after = told(limits, giving(clashed), cutShort).after;
    expect(continuesOf(after)).toEqual({
      interrupted: true,
      session: "cut-short",
      feedback: { kind: "conflict" },
      clean: true,
    });
  });
});

describe("a run that gives its place before its agent began", () => {
  const waitingStreams: readonly [string, StreamState][] = [
    ["its first run", planned(limits)],
    ["a run after a refusal", told(limits, planned(limits), start, ran, ...refusedForGood).after],
    ["a clean start", { ...Object(planned(limits)), startsClean: true, session: "left-before" }],
    ["a clash to put on the trunk", { ...Object(planned(limits)), feedback: { kind: "conflict" } }],
    [
      "a run of a hold that ended",
      { ...Object(planned(limits)), hold: { runtime: "claude", until: 1, why: "" } },
    ],
  ];
  const lastWords = [
    ["its setup was cut short", setupCutShort, {}, 0],
    ["it was never started", neverBegan, {}, 0],
    [
      "its session had no turn",
      cutWithoutTurn,
      { usage: cutWithoutTurn.usage, session: "never-spoke", base: BASE },
      cutWithoutTurn.usage.costMicroUsd,
    ],
  ] as const;

  it.each(
    waitingStreams.flatMap(([waitedFor, waiting]) =>
      lastWords.map(([how, word, left, cost]) => ({ waitedFor, waiting, how, word, left, cost })),
    ),
  )("waits again for $waitedFor as before when $how", ({ waiting, word, left, cost }) => {
    const { attempt, spentMicroUsd } = Object(waiting);
    const under = giving(waiting);
    const turn = told(limits, under, word);
    expect(turn.events).toStrictEqual([{ type: "PlaceGiven", step: 0, attempt, agentBegan: false, ...left }]);
    expect(turn.after).toStrictEqual({
      ...waiting,
      ask: askOf(under),
      spentMicroUsd: spentMicroUsd + cost,
      gavePlace: { goesOnBy: undefined },
    });
    expect(isWaitingAfterGivingPlace(turn.after)).toBe(true);
    expect(continuesOf(turn.after)).toEqual(continuesOf(waiting));
  });

  it("still goes on from the run cut before it", () => {
    const cutOnce = told(limits, giving(), cutShort).after;
    const cutTwice = told(limits, giving(cutOnce), setupCutShort).after;
    expect(cutTwice).toStrictEqual({ ...cutOnce, ask: askOf(cutTwice) });
  });
});

describe("a run that ends by itself with an answer while it gives its place", () => {
  const until = instantAt(9);
  it.each([
    ["done", ran],
    ["with work out of its reach", outOfReach],
    ["blocked outside", { ...cutShort, outcome: { kind: "blocked_outside", why: "No program starts." } }],
    ["put off", { ...cutShort, outcome: { kind: "postponed", until, why: "Out of quota." } }],
    ["with a request called invalid", { ...cutShort, outcome: { kind: "invalid_request", why: "Empty." } }],
  ])("counts as it always does: %s", (_how, answer) => {
    const asAlways = told(limits, running(), answer);
    const turn = told(limits, giving(), answer);
    expect(turn.events).toStrictEqual(asAlways.events);
    expect(turn.after).toStrictEqual(asAlways.after);
    expect(effectsOfTurn(turn)).toEqual(effectsOfTurn(asAlways));
  });

  it("leaves no order behind when its work is out of reach and the stream parks at once", () => {
    const parked = told(NO_REPLAN_POLICY, giving(), outOfReach);
    expect(parked.after).toMatchObject({ status: "parked", at: { isToldToGivePlace: false } });
    expect(parked.after).toStrictEqual(told(NO_REPLAN_POLICY, running(), outOfReach).after);
  });

  it("is told apart from one that nobody told to give its place, which fails as it always does", () => {
    const types = (word: object) => told(limits, running(), word).events.map(({ type }) => type);
    expect(types(gaveUp)).toEqual(["RunFailed", "StepRetryGranted"]);
    expect(types(pastLimit())).toEqual(["RunPastLimit", "ReplanningStarted"]);
    expect(types(cutWithoutTurn)).toEqual(["RunWithoutTurn", "StreamParked"]);
    expect(types(setupCutShort)).toEqual(["SetupCouldNotRun", "StreamParked"]);
    expect(types(noReport)).toEqual(["StreamParked"]);
  });
});

describe("a cancel of a stream that gives its place", () => {
  it("stops it as today while the run has not said its last word", () => {
    const asToday = told(limits, running(), cancel, cutShort);
    const turn = told(limits, giving(), cancel, cutShort);
    expect(turn.events).toStrictEqual(asToday.events);
    expect(told(limits, turn.after, resume).after).toStrictEqual(told(limits, asToday.after, resume).after);
  });

  it("parks it at once after that word, and a resume goes on in the same session", () => {
    const gave = told(limits, giving(), cutShort).after;
    const parked = told(limits, gave, cancel);
    expect(parked.events).toMatchObject([{ type: "StreamParked", reason: "cancelled" }]);
    expect(isWaitingAfterGivingPlace(parked.after)).toBe(false);
    const resumed = told(limits, parked.after, resume).after;
    expect(resumed).toStrictEqual({ ...gave, letIn: undefined, partOfBoros: undefined });
    expect(isWaitingAfterGivingPlace(resumed)).toBe(true);
    expect(continuesOf(resumed)).toEqual({ interrupted: true, session: "cut-short" });
  });
});

describe("a stream that gave its place when its next run meets a setup that could not run", () => {
  it("waits, once taken up, for the run that was cut, as if the next one had never been asked for", () => {
    const gave = told(limits, giving(), cutShort).after;
    const resumed = told(limits, gave, start, setupCutShort, resume).after;
    expect(resumed).toStrictEqual({ ...gave, letIn: undefined, partOfBoros: undefined, ask: askOf(resumed) });
  });
});

describe("a stream past its forecast because of the run that gave its place", () => {
  const spentTooMuch = { ...cutShort, usage: { ...WORKED, costMicroUsd: 60_000_000 } };
  const types = (...words: object[]) =>
    told(limits, giving(planned(limits, ONE_STEP)), spentTooMuch, ...words).events.map(({ type }) => type);

  it("has that run made first, and its analyst asked after it", () => {
    expect(types(start)).toEqual(["RunStarted"]);
    expect(types(start, gaveUp, start)).toEqual(["AnalystAsked"]);
  });

  it("has that run made first also when it gives its place again before its agent began", () => {
    expect(types(start, givePlace, neverBegan, start)).toEqual(["RunStarted"]);
  });
});
