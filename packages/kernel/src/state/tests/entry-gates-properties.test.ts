import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { plan, policyWithLadderSoonAtItsEnd } from "../../testing/arbitraries.ts";
import { cancel, effectsOfTurn, resume, told } from "../../testing/telling.ts";
import { askOf, instantAt, type Turn, walk } from "../../testing/walk.ts";
import type { StreamEvent } from "../events.ts";
import { isInFlight, isUnfinished, wantsPlace } from "../state.ts";

const choices = fc.array(fc.nat(), { maxLength: 120, size: "max" });
const drawnWalks = (
  await fc.sample(fc.tuple(plan, policyWithLadderSoonAtItsEnd, choices), { numRuns: 1_500, seed: 24 })
).map(([steps, limits, picks]) => ({ limits, turns: walk(steps, limits, picks, true) }));
const turnsProving = drawnWalks.flatMap(({ limits, turns }) =>
  turns.filter(({ after }) => after.status === "proving").map((turn) => ({ limits, turn })),
);

type Owed = "nothing" | "last gates" | "last gates passed" | "rebased" | "sent back";

function whatIsOwedAfter(owed: Owed, event: StreamEvent): Owed {
  if (event.type === "EntryGatesAwaited") return "last gates";
  if (owed !== "last gates") return owed;
  if (event.type === "GatesPassed" && event.purpose === "entry") return "last gates passed";
  if (event.type === "StreamRebased") return "rebased";
  return event.type === "RunStarted" ? "sent back" : owed;
}

function countMergesByWhatWasOwed(turns: readonly Turn[], merges: Map<Owed, number>): void {
  let owed: Owed = "nothing";
  for (const event of turns.flatMap(({ events }) => events)) {
    owed = whatIsOwedAfter(owed, event);
    if (event.type === "StreamMerged") merges.set(owed, (merges.get(owed) ?? 0) + 1);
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

  it("leaves them for the trunk with the same head when they pass, and is read from the first when they refuse", () => {
    const answered = drawnWalks
      .flatMap(({ turns }) => turns)
      .filter(({ before, events }) => before.status === "proving" && events.length > 0);
    const seen = new Set(answered.map(({ events }) => events[0]?.type));
    for (const turn of answered) expectAnswerTaken(turn);
    expect([...seen].sort()).toEqual([
      "GatesAskedAgain",
      "GatesCouldNotRun",
      "GatesFailed",
      "GatesPassed",
      "StreamParked",
    ]);
  });
});
