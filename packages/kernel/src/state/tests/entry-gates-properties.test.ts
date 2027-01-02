import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { plan, policyWithLadderSoonAtItsEnd } from "../../testing/arbitraries.ts";
import { cancel, effectsOfTurn, resume, told } from "../../testing/telling.ts";
import { askOf, instantAt, type Turn, walk } from "../../testing/walk.ts";
import type { StreamEvent } from "../events.ts";
import { isInFlight, isUnfinished, type StreamState, wantsPlace } from "../state.ts";

const choices = fc.array(fc.nat(), { maxLength: 120, size: "max" });
const drawnWalks = (
  await fc.sample(fc.tuple(plan, policyWithLadderSoonAtItsEnd, choices), { numRuns: 4_000, seed: 24 })
).map(([steps, limits, picks]) => ({ limits, turns: walk(steps, limits, picks, true) }));
const turnsProving = drawnWalks.flatMap(({ limits, turns }) =>
  turns.filter(({ after }) => after.status === "proving").map((turn) => ({ limits, turn })),
);

type Owed = "nothing" | "last gates" | "last gates passed" | "rebased" | "sent back";

function whatIsOwedAfter(owed: Owed, event: StreamEvent): Owed {
  if (event.type === "EntryGatesAwaited") return "last gates";
  if (owed !== "last gates") return owed;
  if (event.type === "GatesPassed" && event.purpose === "entry") return "last gates passed";
  if (event.type === "StreamRebased" || event.type === "ClashJoined") return "rebased";
  return event.type === "RunStarted" ? "sent back" : owed;
}

function countMergesByWhatWasOwed(turns: readonly Turn[], merges: Map<Owed, number>): void {
  let owed: Owed = "nothing";
  for (const event of turns.flatMap(({ events }) => events)) {
    owed = whatIsOwedAfter(owed, event);
    if (event.type === "StreamMerged") merges.set(owed, (merges.get(owed) ?? 0) + 1);
  }
}

function attemptOf(state: StreamState): number | undefined {
  return "attempt" in state ? state.attempt : undefined;
}

function expectAnswerOfMovedTrunkTaken({ before, events, after }: Turn): void {
  const [event] = events;
  if (event?.type === "StreamRebased" || event?.type === "ClashJoined") {
    expect(after).toMatchObject({ status: "reverifying", head: event.head, awaits: "gates", doubts: [] });
    expect(attemptOf(after)).toBe(attemptOf(before));
  }
  if (event?.type === "StepRetryGranted") {
    expect(event.feedback.kind).toBe("conflict");
    expect(after).toMatchObject({ status: "ready", reviewRound: 0, feedback: { kind: "conflict" } });
  }
  if (event?.type === "AnalystAskedAtLadderEnd") {
    expect(after).toMatchObject({ status: "analyzing", failure: { kind: "conflict" } });
  }
}

function expectAnswerTaken({ before, events, after }: Turn): void {
  const [event, next] = events;
  if (event?.type === "GatesPassed" && before.status === "proving") {
    expect(after).toMatchObject({ status: "integrating", head: before.head });
  }
  if (event?.type !== "GatesFailed") return;
  expect(event.purpose).toBe("entry");
  expect(next).toMatchObject({ feedback: { kind: "change_refused", gate: event.gate } });
  expect(after).toMatchObject({ reviewRound: 0 });
  expect("letIn" in after ? after.letIn : undefined).toBeUndefined();
}

describe("a stream that was answered that its last gates are next, whatever else it is told", () => {
  it("never merges before they passed, unless it was sent back in between", () => {
    const merges = new Map<Owed, number>();
    for (const { turns } of drawnWalks) countMergesByWhatWasOwed(turns, merges);
    expect(merges.get("last gates")).toBeUndefined();
    expect(merges.get("last gates passed")).toBeGreaterThan(0);
    expect(merges.get("sent back")).toBeGreaterThan(0);
  });

  it("is in flight with the head it had, holds a place, and asks for them again once it is taken up", () => {
    expect(turnsProving.length).toBeGreaterThan(0);
    for (const { limits, turn } of turnsProving) {
      const { before, after } = turn;
      if (after.status !== "proving") throw new Error(after.status);
      if ("head" in before) expect(after.head).toBe(before.head);
      expect([isInFlight(after), isUnfinished(after), wantsPlace(after, instantAt(1))]).toEqual([
        true,
        true,
        true,
      ]);
      const parked = told(limits, after, cancel).after;
      expect(parked).toMatchObject({ status: "parked", at: { status: "proving" } });
      const resumed = told(limits, parked, resume);
      expect(resumed.after).toMatchObject({ status: "proving", head: after.head, doubts: after.doubts });
      expect(effectsOfTurn(resumed)).toEqual([{ kind: "RunGates", purpose: "entry", ask: askOf(after) + 1 }]);
    }
  });

  it("never has a log that is inconsistent once the trunk moved before they started, whatever comes after", () => {
    const movedBeforeThem = drawnWalks.flatMap(({ turns }) => {
      const moved = turns.findIndex(
        ({ before, command, events }) =>
          before.status === "proving" && command.type === "ReportIntegration" && events.length > 0,
      );
      return moved === -1 ? [] : [turns.slice(moved)];
    });
    const answers = new Set<string>();
    for (const [answered, ...later] of movedBeforeThem) {
      if (answered?.command.type !== "ReportIntegration") throw new Error("No answer of the trunk.");
      answers.add(answered.command.outcome.kind);
      expectAnswerOfMovedTrunkTaken(answered);
      for (const { after } of [answered, ...later]) expect(after.status).not.toBe("inconsistent");
    }
    expect([...answers].sort()).toEqual(["conflict", "joined", "rebased"]);
  });

  it("leaves them for the trunk with the same head when they pass, and is read from the first when they refuse", () => {
    const answered = drawnWalks
      .flatMap(({ turns }) => turns)
      .filter(({ before, events }) => before.status === "proving" && events.length > 0)
      .filter(({ command }) => command.type !== "SayUrgency");
    const seen = new Set(answered.map(({ events }) => events[0]?.type));
    for (const turn of answered) expectAnswerTaken(turn);
    expect([...seen].sort()).toEqual([
      "AnalystAskedAtLadderEnd",
      "ClashJoined",
      "GatesAskedAgain",
      "GatesCouldNotRun",
      "GatesFailed",
      "GatesPassed",
      "StepRetryGranted",
      "StreamParked",
      "StreamRebased",
    ]);
  });
});
