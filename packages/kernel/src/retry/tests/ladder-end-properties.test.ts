import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { effectsAfter, effectsOf } from "../../effects/effects.ts";
import { evolve } from "../../evolve/evolve.ts";
import type { StreamEvent } from "../../state/events.ts";
import { lastNumberGiven } from "../../state/progress.ts";
import { type AnalyzingAtLadderEnd, isWaitingAfterGivingPlace, type StreamState } from "../../state/state.ts";
import { plan, policyWithLadderSoonAtItsEnd } from "../../testing/arbitraries.ts";
import { isToldBesideWork } from "../../testing/asked-by-nothing.ts";
import { type LadderEnd, ladderEndOf, withoutWhatAnswerChanges } from "../../testing/ladder-end.ts";
import { apply, askOf, type Turn, usageAt, walk, walkFrom } from "../../testing/walk.ts";

const choices = fc.array(fc.nat(), { maxLength: 120, size: "max" });
const picksOfAnswers = fc.array(fc.nat(), { minLength: 12, maxLength: 12 });
const SAME_WALKS_EVERY_TIME = { numRuns: 10_000, seed: 5 };
const drawn = await fc.sample(
  fc.tuple(plan, policyWithLadderSoonAtItsEnd, choices, picksOfAnswers),
  SAME_WALKS_EVERY_TIME,
);

const STATUSES_IT_IS_ASKED_IN = [
  "checking",
  "diagnosing",
  "integrating",
  "proving",
  "replanning",
  "running",
  "verifying",
];
const GO_ON: StreamEvent = { type: "AnalystSaidGoOnAtLadderEnd", why: "Go on.", usage: usageAt(1) };

const whereItWaits = (state: StreamState): StreamState =>
  state.status === "stopping" || state.status === "parked" ? state.at : state;

function isAtLadderEnd(state: StreamState): boolean {
  const waiting = whereItWaits(state);
  return waiting.status === "analyzing" && waiting.question === "ladder_end";
}

const lastNumberOf = (state: StreamState) => ("ask" in state ? lastNumberGiven(state) : askOf(state));

const partNamedIn = (state: StreamState) => ("partOfBoros" in state ? state.partOfBoros : undefined);

function spentByStream(state: StreamState): number {
  const holder = whereItWaits(state);
  if (!("spentMicroUsd" in holder)) throw new Error(`A stream that is ${state.status} spent nothing.`);
  return holder.spentMicroUsd;
}

function costOfSessionsIn({ events }: Turn): number {
  const costs = events.map((event) => ("usage" in event && event.usage ? event.usage.costMicroUsd : 0));
  return costs.reduce((total, cost) => total + cost, 0);
}

function turnsUntilQuestionEnds(turns: readonly Turn[]): readonly Turn[] {
  const last = turns.findIndex(({ after }) => !isAtLadderEnd(after));
  return last === -1 ? turns : turns.slice(0, last + 1);
}

const wholeWalks = drawn.map(([steps, limits, picks, answers]) => ({
  steps,
  limits,
  answers,
  turns: walk(steps, limits, picks, true),
}));
const asked: { end: LadderEnd; turns: readonly Turn[] }[] = wholeWalks.flatMap(
  ({ steps, limits, answers, turns: before }) =>
    before.flatMap((turn) => {
      const end = ladderEndOf(turn, limits);
      if (end === undefined) return [];
      const turns = walkFrom(end.asked, steps, limits, answers, true);
      return [{ end, turns: turnsUntilQuestionEnds(turns) }];
    }),
);
const everyTurn = asked.flatMap(({ end, turns }) => turns.map((turn) => ({ end, turn })));

describe("a stream whose analyst is asked at the end of its ladder, whatever came before and whatever is told to it", () => {
  it("is made by a go on exactly what a resume by a person makes of it parked, from every state it can be asked in, but that it keeps the part of boros that was named", () => {
    const seen = new Set<string>();
    let keptPart = 0;
    for (const { end } of asked) {
      const byPerson = apply(end.parkedToday, { type: "ResumeStream" }, end.limits).after;
      const goneOn = evolve(end.asked, GO_ON);
      expect(goneOn.status).toBe("ready");
      expect(withoutWhatAnswerChanges(goneOn)).toEqual(withoutWhatAnswerChanges(byPerson));
      expect(partNamedIn(goneOn)).toEqual(partNamedIn(end.stood));
      expect(partNamedIn(byPerson)).toBeUndefined();
      seen.add(end.stood.status);
      if (partNamedIn(goneOn) !== undefined) keptPart += 1;
    }
    expect([...seen].sort()).toEqual(STATUSES_IT_IS_ASKED_IN);
    expect(keptPart).toBeGreaterThan(0);
  });

  it("is made so too when the analyst failed, was put off or was cancelled and asked again before", () => {
    let goneOn = 0;
    for (const { end, turn } of everyTurn) {
      if (turn.events[0]?.type !== "AnalystSaidGoOnAtLadderEnd") continue;
      const byPerson = apply(end.parkedToday, { type: "ResumeStream" }, end.limits).after;
      expect(withoutWhatAnswerChanges(turn.after)).toEqual(withoutWhatAnswerChanges(byPerson));
      goneOn += 1;
    }
    expect(goneOn).toBeGreaterThan(0);
  });

  it("is parked where it stood, with the reason of its analyst when that says stop and with the words of before when none could be had", () => {
    const ways = new Set<string>();
    for (const { end, turn } of everyTurn) {
      const { events, after } = turn;
      if (after.status !== "parked" || after.reason !== "attempts_exhausted") continue;
      const [first] = events;
      const stop = first?.type === "AnalystSaidStopAtLadderEnd" ? first : undefined;
      expect(after.detail).toBe(stop?.why ?? end.parkedToday.detail);
      expect(withoutWhatAnswerChanges(after.at)).toEqual(withoutWhatAnswerChanges(end.parkedToday.at));
      ways.add(first?.type ?? "");
    }
    expect([...ways].sort()).toEqual(["AnalystFailed", "AnalystSaidStopAtLadderEnd", "StreamParked"]);
  });

  it("is left only by an answer that was taken or by a park, never for a failure boros takes up by itself, and by no log that cannot be", () => {
    for (const { turn } of everyTurn) {
      const { before, events, after } = turn;
      expect(after.status).not.toBe("inconsistent");
      expect(events).not.toContainEqual(expect.objectContaining({ reason: "effect_failed" }));
      if (before.status !== "analyzing" || isAtLadderEnd(after)) continue;
      expect(["ready", "replanning", "parked"]).toContain(after.status);
    }
  });

  it("counts in what it spent what each session cost", () => {
    let counted = 0;
    for (const { turn } of everyTurn) {
      const cost = costOfSessionsIn(turn);
      expect(spentByStream(turn.after)).toBe(spentByStream(turn.before) + cost);
      if (cost > 0) counted += 1;
    }
    expect(counted).toBeGreaterThan(0);
  });

  it("has its analyst asked by one effect of its own whenever it waits for the answer, which may be to go on just when that is taken", () => {
    const told = new Set<string>();
    const waits = [
      ...asked.map(({ end }) => ({ end, state: end.asked, effects: effectsOf(end.asked, end.question) })),
      ...everyTurn
        .filter(({ turn }) => turn.events.length > 0 && !isToldBesideWork(turn.command))
        .filter(({ turn }) => turn.after.status === "analyzing" && turn.command.type !== "GivePlace")
        .filter(({ turn }) => !isWaitingAfterGivingPlace(turn.after))
        .map(({ end, turn }) => ({
          end,
          state: turn.after,
          effects: effectsAfter(turn.before, turn.events).effects,
        })),
    ];
    for (const { end, state, effects } of waits) {
      const [effect, ...others] = effects;
      expect(others).toEqual([]);
      if (effect?.kind !== "AnalyzeLadderEnd") throw new Error(`The stream asks for ${effect?.kind}.`);
      expect(effect).toMatchObject({ ask: askOf(state), feedback: end.failure });
      const goOn = { kind: "go_on_anew", why: "Go on." } as const;
      const report = { type: "ReportAnalysis", ask: askOf(state), outcome: goOn, usage: usageAt(1) } as const;
      const [answered] = apply(state, report, end.limits).events;
      expect(effect.goOn === "may_be_answered").toBe(answered?.type === "AnalystSaidGoOnAtLadderEnd");
      told.add(effect.goOn);
    }
    expect([...told].sort()).toEqual(["let_go_on_already", "may_be_answered", "nothing_moved"]);
  });

  it("gives each ask of its analyst the next number, so that a report of the one before counts for nothing", () => {
    const asksAgain = everyTurn.filter(
      ({ turn: { events, after } }) =>
        after.status === "analyzing" &&
        events.some(({ type }) => ["AnalystFailed", "AnalystPostponed", "StreamResumed"].includes(type)),
    );
    expect(asksAgain.length).toBeGreaterThan(0);
    for (const { turn } of asksAgain) expect(askOf(turn.after)).toBe(askOf(whereItWaits(turn.before)) + 1);
    for (const { end } of asked) expect(askOf(end.asked)).toBe(lastNumberOf(end.stood) + 1);
  });
});

type Parked = Extract<StreamEvent, { readonly type: "StreamParked" }>;
type ParkInWalk = { readonly park: Parked; readonly turn: Turn; readonly beforeIt: StreamEvent | undefined };

const parksInWholeWalks = wholeWalks.flatMap(({ turns }) =>
  turns.flatMap((turn) =>
    turn.events.flatMap((event, place): ParkInWalk[] =>
      event.type === "StreamParked" ? [{ park: event, turn, beforeIt: turn.events[place - 1] }] : [],
    ),
  ),
);

const FAILURES_IT_IS_ASKED_ABOUT = ["change_refused", "conflict", "gate_failed", "past_limit", "run_failed"];
const NO_NEW_PLAN_CAME = "A new plan of what was left was asked for, and none came. ";
const WORDS_WHEN_NO_ANALYST_COULD_BE_HAD =
  /^(?:the agent gave up|The run passed its time limit at turn \d+\.|The gate tests failed\.|The gate tests refused the whole change once every step was committed\.|The stream changes the same lines as a commit that entered the trunk first\.)$/;

function readWhyParked({ turn, beforeIt }: ParkInWalk, asked: AnalyzingAtLadderEnd): string {
  if (beforeIt?.type === "AnalystSaidStopAtLadderEnd") return "stop";
  if (beforeIt === undefined && turn.command.type === "ReportEffectFailure") return "could not be asked";
  const wasLastTry = asked.failures + 1 === turn.policy.maxAttemptsPerStep;
  if (beforeIt?.type === "AnalystFailed" && wasLastTry) return "gave no answer";
  throw new Error(`A stream was parked for its attempts right after ${beforeIt?.type}.`);
}

describe("a park anywhere in a walk, whatever is told to the stream and in whatever order", () => {
  it("is for its attempts only right after its analyst said stop, or when no analyst could be had, and both are reached from every place and every failure a ladder ends on, the gates of a step too", () => {
    const ways = new Set<string>();
    const reached = new Set<string>();
    for (const parked of parksInWholeWalks) {
      const { before } = parked.turn;
      if (parked.park.reason !== "attempts_exhausted") continue;
      if (before.status !== "analyzing" || before.question !== "ladder_end") {
        throw new Error(`A stream that was ${before.status} was parked before an analyst read it.`);
      }
      const way = readWhyParked(parked, before);
      if (way !== "stop") {
        const words = parked.park.detail;
        expect(words.startsWith(NO_NEW_PLAN_CAME)).toBe(before.endedAt.status === "replanning");
        expect(words.replace(NO_NEW_PLAN_CAME, "")).toMatch(WORDS_WHEN_NO_ANALYST_COULD_BE_HAD);
      }
      ways.add(way);
      const answer = way === "stop" ? "stop" : "no analyst";
      reached.add(`${before.endedAt.status}: ${answer}`).add(`${before.failure.kind}: ${answer}`);
    }
    expect([...ways].sort()).toEqual(["could not be asked", "gave no answer", "stop"]);
    const everyEnd = [...STATUSES_IT_IS_ASKED_IN, ...FAILURES_IT_IS_ASKED_ABOUT];
    expect([...reached].sort()).toEqual(
      everyEnd.flatMap((from) => [`${from}: no analyst`, `${from}: stop`]).sort(),
    );
  });

  it("comes with no question at the end of the ladder when it is for another reason, and after none for the reasons a ladder ends on", () => {
    const LADDER_ENDS_ON = [
      "broken_after_rebase",
      "needs_authorization",
      "out_of_reach",
      "review_not_converging",
    ];
    const seen = new Set<string>();
    for (const { park, turn } of parksInWholeWalks) {
      if (park.reason === "attempts_exhausted") continue;
      expect(turn.events.map(({ type }) => type)).not.toContain("AnalystAskedAtLadderEnd");
      if (LADDER_ENDS_ON.includes(park.reason)) expect(turn.before.status).not.toBe("analyzing");
      seen.add(park.reason);
    }
    expect([...seen]).toEqual(expect.arrayContaining(LADDER_ENDS_ON));
  });
});
