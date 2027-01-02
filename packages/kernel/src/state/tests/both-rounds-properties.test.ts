import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { decide } from "../../decide/decide.ts";
import { effectsAfter } from "../../effects/effects.ts";
import type { CommitId } from "../../plan/plan.ts";
import type { Policy } from "../../policy/policy.ts";
import { policyWithLadderSoonAtItsEnd } from "../../testing/arbitraries.ts";
import { isToldBesideWork } from "../../testing/asked-by-nothing.ts";
import {
  awaitingBothRounds,
  numberOf,
  reportsOfEitherSideTakenUnder,
  SIDES,
  toldBy,
  worldFailed,
} from "../../testing/both-rounds.ts";
import { cancel, resume, told } from "../../testing/telling.ts";
import { instantAt, type Turn, walkFrom } from "../../testing/walk.ts";
import { leaveOutEventsOfMends } from "../../testing/walk-mends.ts";
import type { StreamEvent } from "../events.ts";
import { isUnheldRoundBesideChecks } from "../evolution.ts";
import { lastNumberGiven } from "../progress.ts";
import { type StreamState, wantsPlace } from "../state.ts";

const ONE_STEP_OF_WORK = [{ title: "Do the work", instructions: "Do it." }];
const choices = fc.array(fc.nat(), { maxLength: 40, size: "max" });
const BOTH = awaitingBothRounds();
const drawnWalks = (
  await fc.sample(fc.tuple(policyWithLadderSoonAtItsEnd, choices), { numRuns: 1_500, seed: 7 })
).map(([limits, picks]) => ({ limits, turns: walkFrom(BOTH, ONE_STEP_OF_WORK, limits, picks, true) }));
const drawnTurns = drawnWalks.flatMap(({ limits, turns }) => turns.map((turn) => ({ limits, turn })));

const hasBothOpen = (state: StreamState) => isUnheldRoundBesideChecks(state) && !state.unheld.hasPassed;
const turnsWithBothOpen = drawnTurns.filter(({ turn }) => hasBothOpen(turn.before));

type Round = "integration" | "entry";
type Owed = { readonly head: CommitId; readonly rounds: ReadonlySet<Round> };

const headOf = (state: StreamState) => ("head" in state ? state.head : undefined);

function whatIsOwedAfter(owed: Owed | undefined, event: StreamEvent, before: StreamState): Owed | undefined {
  const head = headOf(before);
  switch (event.type) {
    case "StreamRebased":
    case "ClashJoined":
      return { head: event.head, rounds: new Set(["integration"]) };
    case "EntryGatesAwaited":
      return head && { head, rounds: new Set([...(owed?.rounds ?? []), "entry"]) };
    case "GatesPassed":
      return (
        owed && { ...owed, rounds: new Set([...owed.rounds].filter((round) => round !== event.purpose)) }
      );
    case "RunStarted":
    case "JoiningUndone":
      return undefined;
    default:
      return owed;
  }
}

function expectNothingOwedAtTrunk(owed: Owed, after: StreamState): void {
  expect([...owed.rounds]).toEqual([]);
  if (after.status === "integrating") expect(after.head).toBe(owed.head);
}

function countArrivalsAtTrunk(turns: readonly Turn[]): number {
  let reached = 0;
  let owed: Owed | undefined = { head: BOTH.head, rounds: new Set(["integration", "entry"]) };
  for (const { before, events, after } of turns) {
    owed = events.reduce<Owed | undefined>((sofar, event) => whatIsOwedAfter(sofar, event, before), owed);
    if (owed === undefined || (after.status !== "integrating" && after.status !== "merged")) continue;
    expectNothingOwedAtTrunk(owed, after);
    reached += 1;
  }
  return reached;
}

function whatHasNotPassed(state: StreamState): string[] {
  if (state.status === "proving") return ["RunGates"];
  return hasBothOpen(state) ? ["AwaitChecks", "RunGates"] : ["AwaitChecks"];
}

function endInEachWay(limits: Policy, state: StreamState): StreamState[] {
  const failed = hasBothOpen(state)
    ? SIDES.map((side) => toldBy(side, limits, state, worldFailed))
    : [told(limits, state, worldFailed)];
  return [told(limits, state, cancel), ...failed].map(({ after }) => after);
}

describe("a stream with the checks at the remote and the unheld gates under way, whatever it is told", () => {
  it("goes on to the trunk and into it only with a pass of each for the very head that enters", () => {
    const reached = drawnWalks.reduce((sum, { turns }) => sum + countArrivalsAtTrunk(turns), 0);
    expect(reached).toBeGreaterThan(0);
  });

  it("is told by either side first, and each answer it may get is reached with both open", () => {
    const seen = turnsWithBothOpen.flatMap(({ turn: { before, command, events } }) =>
      "ask" in command && isUnheldRoundBesideChecks(before)
        ? events.map(({ type }) => `${command.ask === before.ask ? "checks" : "unheld gates"}, ${type}`)
        : [],
    );
    expect([...new Set(seen)].sort()).toEqual([
      "checks, AnalystAskedAtLadderEnd",
      "checks, ChecksSent",
      "checks, ChecksToldStuck",
      "checks, ClashJoined",
      "checks, GatesAskedAgain",
      "checks, GatesCouldNotRun",
      "checks, GatesFailed",
      "checks, GatesPassed",
      "checks, MendWent",
      "checks, ShortMendOpened",
      "checks, StepRetryGranted",
      "checks, StreamParked",
      "checks, StreamRebased",
      "checks, StuckChecksWentOn",
      "unheld gates, AnalystAskedAtLadderEnd",
      "unheld gates, ClashJoined",
      "unheld gates, GatesAskedAgain",
      "unheld gates, GatesCouldNotRun",
      "unheld gates, GatesFailed",
      "unheld gates, GatesPassed",
      "unheld gates, StepRetryGranted",
      "unheld gates, StreamParked",
      "unheld gates, StreamRebased",
    ]);
  });

  it("takes each report once, and one that comes back late changes nothing", () => {
    for (const { limits, turn } of drawnTurns) {
      const { command, events, after } = turn;
      if (!("ask" in command) || isToldBesideWork(command) || events.length === 0) continue;
      expect(decide(after, command, limits)).toMatchObject({
        ok: false,
        refusal: { reason: "stale_report" },
      });
    }
  });

  it("keeps the number of the side that did not answer, and gives no number twice", () => {
    for (const { turn } of turnsWithBothOpen) {
      const { before, events, after, command } = turn;
      const asked = effectsAfter(before, events).effects.flatMap((effect) =>
        "ask" in effect ? [effect.ask] : [],
      );
      const last = "ask" in before ? lastNumberGiven(before) : 0;
      expect(asked.every((ask) => ask > last)).toBe(true);
      expect(new Set(asked).size).toBe(asked.length);
      const staysOnItsWay = events.length === 1 && command.type === "ReportGates";
      if (!staysOnItsWay) continue;
      const other = command.ask === numberOf("checks", before) ? "unheld gates" : "checks";
      expect(reportsOfEitherSideTakenUnder(numberOf(other, before), after)).toContain("ReportGates");
      expect(reportsOfEitherSideTakenUnder(command.ask, after)).toEqual([]);
    }
  });

  it("spends one attempt on a refusal that counts, and hears neither side after it", () => {
    let refusals = 0;
    for (const { turn } of turnsWithBothOpen) {
      const { before, events, after } = turn;
      if (events[0]?.type !== "GatesFailed" || !("attempt" in before)) continue;
      refusals += 1;
      const [, next, ...others] = leaveOutEventsOfMends(events);
      expect(next).toBeDefined();
      expect(others).toEqual([]);
      if (next?.type === "StepRetryGranted") expect(next.attempt).toBe(before.attempt + 1);
      for (const side of SIDES) {
        expect(reportsOfEitherSideTakenUnder(numberOf(side, before), after)).toEqual([]);
      }
    }
    expect(refusals).toBeGreaterThan(0);
  });

  it("can always be ended, by a cancel and by what either side could not do, and asks for what had not passed", () => {
    const waiting = drawnTurns.filter(
      ({ turn: { after } }) => after.status === "proving" || isUnheldRoundBesideChecks(after),
    );
    expect(waiting.length).toBeGreaterThan(0);
    for (const { limits, turn } of waiting) {
      const { after } = turn;
      for (const ended of endInEachWay(limits, after)) {
        expect(ended).toMatchObject({ status: "parked", at: { status: after.status } });
        const resumed = told(limits, ended, resume);
        const { effects } = effectsAfter(resumed.before, resumed.events);
        expect(effects.map(({ kind }) => kind)).toEqual(whatHasNotPassed(after));
        expect(headOf(resumed.after)).toBe(headOf(after));
      }
    }
  });

  it("wants a place while the unheld gates did not pass, and none when only the checks are left", () => {
    const seen = new Set<boolean>();
    for (const { after } of drawnTurns.map(({ turn }: { turn: Turn }) => turn)) {
      if (!isUnheldRoundBesideChecks(after)) continue;
      seen.add(after.unheld.hasPassed);
      expect(wantsPlace(after, instantAt(1))).toBe(!after.unheld.hasPassed);
    }
    expect(seen.size).toBe(2);
  });
});
