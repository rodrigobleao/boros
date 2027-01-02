import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { plan, policy } from "../../testing/arbitraries.ts";
import { leaveOutUrgency } from "../../testing/asked-by-nothing.ts";
import {
  isOrderToGoOnGiven,
  type TurnBesideOrder,
  tellWhereOrderStands,
} from "../../testing/order-to-go-on.ts";
import { addressed, gaveUp } from "../../testing/telling.ts";
import { leaveOutTrunkCompared } from "../../testing/trunk-comparisons.ts";
import { apply, type Turn, walk } from "../../testing/walk.ts";
import {
  isWaitingAfterGivingPlace,
  isWhereLadderEnds,
  type StreamState,
  type WhereLadderEnds,
} from "../state.ts";

const choices = fc.array(fc.nat(), { maxLength: 120, size: "max" });
const SAME_WALKS_EVERY_TIME = { numRuns: 2_500, seed: 1 };

const drawnWalks = (await fc.sample(fc.tuple(plan, policy, choices), SAME_WALKS_EVERY_TIME)).map(
  ([steps, limits, picks]) => walk(steps, limits, picks, true),
);
const drawnTurns = drawnWalks.flat();
const drawnTurnsBesideOrder = drawnWalks.flatMap(tellWhereOrderStands);

type Ready = Extract<StreamState, { status: "ready" }>;
type Held = { readonly runtime: string; readonly model?: string | undefined; readonly until: number };

function isPastForecast({ spentMicroUsd, forecast }: Ready): boolean {
  return forecast !== undefined && spentMicroUsd > forecast.costMicroUsd;
}

function withoutWhatAnAnalystMayChange(state: StreamState): object {
  const movement =
    "movement" in state
      ? { ...state.movement, moved: undefined, movedSinceAnyAnalyst: undefined }
      : undefined;
  const maySay = { spentMicroUsd: undefined, forecast: undefined, ask: undefined, otherHolds: undefined };
  return {
    ...leaveOutTrunkCompared(leaveOutUrgency(state)),
    ...maySay,
    movement,
    wasRequestCalledInvalid: undefined,
  };
}

function isHoldKnownIn(known: readonly Held[], { runtime, model, until }: Held): boolean {
  return known.some((hold) => hold.runtime === runtime && hold.model === model && hold.until >= until);
}

function* returnsFromAnalyst(turns: readonly Turn[]) {
  let left: Ready | undefined;
  let refusedAndMoved: Held[] = [];
  for (const { before, events, after } of turns) {
    const types = new Set(events.map(({ type }) => type));
    if (before.status === "ready" && types.has("AnalystAsked")) [left, refusedAndMoved] = [before, []];
    if (types.has("StreamParked")) left = undefined;
    refusedAndMoved.push(
      ...events.filter((event) => event.type === "AnalystPostponed").filter(({ movesTo }) => movesTo),
    );
    if (left !== undefined && after.status === "ready" && types.has("AnalystSaidGoOn")) {
      yield { left, refusedAndMoved, returned: after };
    }
  }
}

function* endsByAnalyst(turns: readonly Turn[]) {
  let left: Ready | undefined;
  for (const turn of turns) {
    if (turn.before.status === "ready" && turn.events[0]?.type === "AnalystAsked") left = turn.before;
    if (left !== undefined && turn.events[0]?.type === "AnalystSaidEnd") yield { left, turn };
  }
}

function* plansAskedByAnalyst(turns: readonly Turn[]) {
  let left: Ready | WhereLadderEnds | undefined;
  let wasAsked = false;
  for (const turn of turns) {
    const [first, second] = turn.events;
    const endsLadder = turn.events.at(-1)?.type === "AnalystAskedAtLadderEnd";
    if (turn.before.status === "ready" && first?.type === "AnalystAsked") left = turn.before;
    if (isWhereLadderEnds(turn.before) && endsLadder) left = turn.before;
    if (second?.type === "ReplanningStarted") wasAsked = first?.type === "AnalystSaidReplan";
    if (left === undefined || !wasAsked || first?.type !== "StreamReplanned") continue;
    yield { left, planned: first, turn };
    wasAsked = false;
  }
}

function describeWhereAnalystWasAsked({ status }: Ready | WhereLadderEnds): string {
  if (status === "ready") return "past its forecast";
  return status === "replanning" ? "without its new plan" : "out of tries";
}

function* startsPastForecast(turns: readonly TurnBesideOrder[]) {
  for (const { turn, isOrderStanding } of turns) {
    const { before, command, events } = turn;
    if (before.status !== "ready" || command.type !== "StartWork" || !isPastForecast(before)) continue;
    const { step, attempt, allSealed } = before;
    yield { place: { step, attempt }, events, isOrderStanding, allSealed };
  }
}

describe("a stream that its analyst ended and that its owner took up", () => {
  it("is never asked for its analyst between that order and the run that uses it up, and past its forecast starts that run where it was", () => {
    for (const { turn, isOrderStanding } of drawnTurnsBesideOrder) {
      if (isOrderStanding) expect(turn.events.map(({ type }) => type)).not.toContain("AnalystAsked");
    }
    const ordered = [...startsPastForecast(drawnTurnsBesideOrder)].filter((start) => start.isOrderStanding);
    for (const { place, events } of ordered) {
      expect(events).toMatchObject([{ type: "RunStarted", ...place }]);
    }
    expect(ordered.filter(({ allSealed }) => allSealed).length).toBeGreaterThan(0);
    expect(ordered.filter(({ allSealed }) => !allSealed).length).toBeGreaterThan(0);
  });

  it("is the only one whose event says that order", () => {
    const said = drawnTurns.flatMap((turn) =>
      turn.events
        .filter((event) => event.type === "StreamResumed")
        .map(({ orderedToGoOn }) => [isOrderToGoOnGiven(turn), orderedToGoOn]),
    );
    expect(new Set(said.map(String))).toEqual(new Set(["true,true", "false,"]));
  });
});

describe("a stream that is told to start, whatever was asked of it before", () => {
  it("has its analyst asked when it spent more than its forecast and is under no order of its owner to go on, and starts its run otherwise, or when it gave the place of that run", () => {
    const seen = new Set<string>();
    for (const { turn, isOrderStanding } of drawnTurnsBesideOrder) {
      const { before, command, events } = turn;
      if (before.status !== "ready" || command.type !== "StartWork") continue;
      const goesOnByItself = isOrderStanding || isWaitingAfterGivingPlace(before);
      const expected = isPastForecast(before) && !goesOnByItself ? "AnalystAsked" : "RunStarted";
      expect(events.map(({ type }) => type)).toEqual([expected]);
      seen.add(expected);
    }
    expect([...seen].sort()).toEqual(["AnalystAsked", "RunStarted"]);
  });

  it("comes back from its analyst as it was, the hold of its run too, but for what it spent, its forecast, its ask, what moved, the order of its owner that was carried out and the routes that its analyst left", () => {
    let cameBack = 0;
    for (const turns of drawnWalks) {
      for (const { left, refusedAndMoved, returned } of returnsFromAnalyst(turns)) {
        expect(withoutWhatAnAnalystMayChange(returned)).toEqual(
          withoutWhatAnAnalystMayChange({ ...left, orderToGoOn: "none" }),
        );
        const known = [...left.otherHolds, ...refusedAndMoved];
        expect(known.filter((hold) => !isHoldKnownIn(returned.otherHolds, hold))).toEqual([]);
        expect(returned.otherHolds.filter((hold) => !isHoldKnownIn(known, hold))).toEqual([]);
        cameBack += 1;
      }
    }
    expect(cameBack).toBeGreaterThan(0);
  });

  it("is given by its analyst only a forecast above what it spent", () => {
    for (const { events, after } of drawnTurns) {
      if (events[0]?.type !== "AnalystSaidGoOn") continue;
      const holder = after.status === "parked" ? after.at : after;
      if (holder.status !== "ready") throw new Error(`An analyst left the stream ${holder.status}.`);
      expect(isPastForecast(holder)).toBe(false);
    }
  });

  it("is parked when its analyst ends it and, once taken up, is where it was but for what was let in and the part of boros that was named, and starts one run before its analyst is asked", () => {
    let ended = 0;
    let askedAfterRun = 0;
    for (const turns of drawnWalks) {
      for (const { left, turn } of endsByAnalyst(turns)) {
        expect(turn.events.map(({ type }) => type)).toEqual(["AnalystSaidEnd", "StreamParked"]);
        expect(turn.after).toMatchObject({ status: "parked", reason: "ended_by_analyst" });
        const { after: takenUp } = apply(turn.after, { type: "ResumeStream" }, turn.policy);
        expect(withoutWhatAnAnalystMayChange(takenUp)).toEqual(
          withoutWhatAnAnalystMayChange({
            ...left,
            letIn: undefined,
            partOfBoros: undefined,
            orderToGoOn: "stands",
          }),
        );
        const { step, attempt } = left;
        const started = apply(takenUp, { type: "StartWork" }, turn.policy);
        expect(started.events).toMatchObject([{ type: "RunStarted", step, attempt }]);
        const failed = apply(started.after, addressed(started.after, gaveUp), turn.policy).after;
        if (failed.status === "ready") {
          const next = apply(failed, { type: "StartWork" }, turn.policy);
          expect(next.events.map(({ type }) => type)).toEqual(["AnalystAsked"]);
          askedAfterRun += 1;
        }
        ended += 1;
      }
    }
    expect(ended).toBeGreaterThan(0);
    expect(askedAfterRun).toBeGreaterThan(0);
  });

  it("is planned again at the step it is at when its analyst says so, unless every step is sealed", () => {
    let started = 0;
    for (const { before, events } of drawnTurns) {
      const [said, next] = events;
      if (before.status !== "analyzing" || said?.type !== "AnalystSaidReplan") continue;
      expect(before.allSealed).toBe(false);
      const feedback = { kind: "asked_by_analyst", why: said.why };
      expect(next).toMatchObject({ type: "ReplanningStarted", step: before.step, feedback });
      started += 1;
    }
    expect(started).toBeGreaterThan(0);
  });

  it("gets from a plan that its analyst asked for new steps from the one it was at, and keeps the ladder's own new plan unless that one was asked for and did not come", () => {
    const askedOf = new Set<string>();
    for (const turns of drawnWalks) {
      for (const { left, planned, turn } of plansAskedByAnalyst(turns)) {
        const after = turn.after.status === "parked" ? turn.after.at : turn.after;
        const didNotCome = left.status === "replanning" ? 1 : 0;
        const replans = left.replans + didNotCome;
        expect(after).toMatchObject({ status: "ready", step: left.step, replans });
        expect(after).toMatchObject({ plan: [...left.plan.slice(0, left.step), ...planned.steps] });
        askedOf.add(describeWhereAnalystWasAsked(left));
      }
    }
    expect([...askedOf].sort()).toEqual(["out of tries", "past its forecast", "without its new plan"]);
  });
});
