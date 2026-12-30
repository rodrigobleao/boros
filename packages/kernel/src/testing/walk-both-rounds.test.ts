import { describe, expect, it } from "vitest";
import { roundAnsweredBy } from "../state/decision.ts";
import { TEST_POLICY } from "./arbitraries.ts";
import { awaitingBothRounds, SIDES, toldBy } from "./both-rounds.ts";
import { passed, planned, refusedByGate, start, told } from "./telling.ts";
import { answers, askOf } from "./walk.ts";
import { numberNoLongerAwaited, stateWaitingOn } from "./walk-both-rounds.ts";

const both = awaitingBothRounds();

describe("a walk of a stream with the checks at the remote and the unheld gates under way", () => {
  it("has each side answer first, at one turn or the next, and both answer at every turn", () => {
    const numbers = [both.ask, both.unheld.ask];
    const answered = [6, 7].map((turn) =>
      answers(both, turn).flatMap((command) => ("ask" in command ? [command.ask] : [])),
    );
    expect(answered.map(([first]) => first)).toEqual(numbers);
    for (const asks of answered) expect([...new Set(asks)].sort()).toEqual(numbers);
  });

  it("takes a late answer from a number that neither side holds", () => {
    const states = SIDES.flatMap((side) => [
      toldBy(side, TEST_POLICY, both, refusedByGate).after,
      toldBy(side, TEST_POLICY, both, passed).after,
    ]);
    for (const state of [both, ...states]) {
      const late = numberNoLongerAwaited(state);
      if (late === undefined) throw new Error("No number was answered before.");
      expect(roundAnsweredBy(state, late)).toBeUndefined();
      const reports = answers(stateWaitingOn(state, late), 6);
      expect(reports.map((command) => "ask" in command && command.ask)).toEqual(reports.map(() => late));
    }
  });

  it("takes it from the number before in any other stream, and from none before the second ask", () => {
    const running = told(TEST_POLICY, planned(), start).after;
    expect([askOf(running), numberNoLongerAwaited(running)]).toEqual([1, undefined]);
    const onItsWay = toldBy(
      "unheld gates",
      TEST_POLICY,
      toldBy("checks", TEST_POLICY, both, passed).after,
      passed,
    );
    expect(numberNoLongerAwaited(onItsWay.after)).toBe(askOf(onItsWay.after) - 1);
  });
});
