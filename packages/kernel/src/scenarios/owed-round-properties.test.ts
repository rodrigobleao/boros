import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { Effect } from "../effects/effects.ts";
import type { StreamEvent } from "../state/events.ts";
import { isOwedRoundAwaited } from "../state/evolution.ts";
import { findStandingCause } from "../state/refused-round.ts";
import { isUnfinished, wantsPlace } from "../state/state.ts";
import { plan, policy } from "../testing/arbitraries.ts";
import { reviewingShortMend } from "../testing/short-mends.ts";
import { checkingWholeChange, effectsOfTurn } from "../testing/telling.ts";
import { apply, instantAt, type Turn, walk, walkFrom } from "../testing/walk.ts";

const SAME_WALKS_EVERY_TIME = { numRuns: 200, seed: 1 };
const choices = fc.array(fc.nat(), { maxLength: 120, size: "max" });

type WalkOfStream = { readonly hasOwedBefore: boolean; readonly turns: readonly Turn[] };

const walks = (await fc.sample(fc.tuple(plan, policy, choices), SAME_WALKS_EVERY_TIME)).flatMap(
  ([steps, limits, picks]): WalkOfStream[] => [
    { hasOwedBefore: false, turns: walk(steps, limits, picks, true) },
    {
      hasOwedBefore: false,
      turns: walkFrom(checkingWholeChange(limits), steps, limits, picks, true),
    },
    { hasOwedBefore: true, turns: walkFrom(reviewingShortMend(), steps, limits, picks, true) },
  ],
);
const turnsOfWalks = walks.flatMap(({ turns }) => turns);

function isShortMend(event: StreamEvent): boolean {
  return event.type === "MendWent" && event.way.kind === "short";
}

function isOrderIntoTrunk(effect: Effect) {
  return effect.kind === "Integrate";
}

function listOrdersIntoTrunk({ hasOwedBefore, turns }: WalkOfStream) {
  let isOwed = hasOwedBefore;
  return turns.flatMap((turn) => {
    isOwed ||= turn.events.some(isShortMend);
    return effectsOfTurn(turn)
      .filter(isOrderIntoTrunk)
      .map((order) => ({ isOwed, saysSo: "roundOwed" in order && order.roundOwed === true }));
  });
}

function listSeals({ turns }: WalkOfStream) {
  let isAfterShortMend = false;
  return turns.flatMap(({ command, events: [first, second] }) => {
    if (first?.type !== "StepSealed") {
      isAfterShortMend ||= [first, second].some((event) => event !== undefined && isShortMend(event));
      return [];
    }
    const seal = {
      isAfterShortMend,
      saysChecksAreNext: command.type === "ReportSeal" && command.checksNext === true,
      next: second?.type,
    };
    isAfterShortMend = false;
    return [seal];
  });
}

describe("a stream whose mend went the short way, whatever else happens to it", () => {
  it("says in every order into the trunk that its round is owed, and one with no short mend says it in none", () => {
    const orders = walks.flatMap(listOrdersIntoTrunk);
    expect(orders.filter(({ isOwed, saysSo }) => isOwed !== saysSo)).toEqual([]);
    expect(new Set(orders.map(({ isOwed }) => isOwed))).toEqual(new Set([true, false]));
  });

  it("holds no place while it waits for the round, and can be ended there", () => {
    const waiting = turnsOfWalks.filter(({ after }) => isOwedRoundAwaited(after));
    expect(waiting.length).toBeGreaterThan(0);
    waiting.forEach(({ after, policy: limits }, turn) => {
      expect([isUnfinished(after), wantsPlace(after, instantAt(turn))]).toEqual([true, false]);
      const ended = apply(after, { type: "CancelStream" }, limits).after;
      expect(ended).toMatchObject({ status: "parked", reason: "cancelled" });
    });
  });

  it("opens no short mend when the round owed is refused, and says that it was that round", () => {
    const refusals = turnsOfWalks.filter(
      ({ before, events: [refusal] }) =>
        isOwedRoundAwaited(before) &&
        refusal?.type === "GatesFailed" &&
        findStandingCause(before.outsideTries, { gate: refusal.gate, refusedBy: "checks" }) === undefined,
    );
    expect(refusals.length).toBeGreaterThan(0);
    for (const { events } of refusals) {
      const way = { kind: "whole", why: { kind: "round_owed" } };
      expect(events[1]).toEqual({ type: "MendWent", way });
      expect(events.map(({ type }) => type)).not.toContain("ShortMendOpened");
    }
  });

  it("has only the first seal after the mend followed by no checks when it says that they are next", () => {
    const seals = walks.flatMap(listSeals);
    const next = (ofShortMend: boolean) =>
      new Set(
        seals
          .filter((seal) => seal.saysChecksAreNext && seal.isAfterShortMend === ofShortMend)
          .map((seal) => seal.next),
      );
    expect(next(true)).toEqual(new Set([undefined]));
    expect(next(false)).toEqual(new Set([undefined, "ChecksAwaited"]));
  });
});
