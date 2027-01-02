import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { plan, policy } from "../../testing/arbitraries.ts";
import { isToldBesideWork } from "../../testing/asked-by-nothing.ts";
import { answers, apply, askOf, type Turn, walk } from "../../testing/walk.ts";
import type { StreamCommand } from "../commands.ts";
import { isAtWork, isUnfinished, needsAuthorization, type Steady } from "../state.ts";

const choices = fc.array(fc.nat(), { maxLength: 120, size: "max" });

/** Where a stream is parked: where it was, but for what was let in, since what parks it is new since that word. */
function keptOf<At extends object>(whereParked: At): At | (At & { letIn: undefined }) {
  return "letIn" in whereParked ? { ...whereParked, letIn: undefined } : whereParked;
}

describe("a stream that is told to stop, whatever it is doing", () => {
  it("stops exactly when it has work ahead of it or is parked, has not begun to enter the trunk and was not told already", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        for (const { before, command, events } of walk(steps, limits, picks, true)) {
          if (command.type !== "CancelStream") continue;
          const parked = before.status === "parked";
          const told = (parked && before.reason === "cancelled") || before.status === "stopping";
          const hasBegunToEnter = before.status === "integrating" && !command.integrationNotBegun;
          const stops = (isUnfinished(before) || parked) && !hasBegunToEnter && !told;
          expect(events.length > 0).toBe(stops);
        }
      }),
    );
  });

  it("is parked where it was, or waits there for the last word of the agent that works for it, unless that work was put off and carries its hold, whatever the hour", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        for (const { before, command, events, after } of walk(steps, limits, picks, true)) {
          // A stream that was parked already stays where it was: see the properties of a cancel.
          if (command.type !== "CancelStream" || events.length === 0 || before.status === "parked") continue;
          // Where the record of its change is seen is no part of where it was: the stream keeps that beside it.
          const { record, urgent, ...doing } = before;
          const waitsOutAHold = "hold" in before && before.hold !== undefined;
          const expected =
            isAtWork(before) && !waitsOutAHold
              ? { status: "stopping", at: doing, ask: askOf(before) }
              : { status: "parked", reason: "cancelled", at: keptOf(doing) };
          expect(after).toMatchObject(expected);
          expect(after.record).toStrictEqual(record);
          expect(after.urgent).toBe(urgent);
        }
      }),
    );
  });

  it("is parked by the last word of that work, whatever it says, and keeps what the work consumed", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        const mayBeLastWord = ({ command }: Turn) => !isToldBesideWork(command);
        for (const turn of walk(steps, limits, picks, true).filter(mayBeLastWord)) {
          const { before, command, events, after } = turn;
          if (before.status !== "stopping" || events.length === 0) continue;
          const consumed = "usage" in command ? command.usage.costMicroUsd : 0;
          expect(after).toMatchObject({
            status: "parked",
            reason: "cancelled",
            detail: before.why,
            at: { status: before.at.status, spentMicroUsd: before.at.spentMicroUsd + consumed },
          });
        }
      }),
    );
  });

  it("never takes, at any later moment, an answer to what it gave up when it was parked", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        const givenUp: StreamCommand[] = [];
        walk(steps, limits, picks, true).forEach((turn, index) => {
          for (const late of givenUp) expect(apply(turn.before, late, limits).events).toEqual([]);
          const parkedByIt = turn.command.type === "CancelStream" && turn.after.status === "parked";
          if (parkedByIt && turn.events.length > 0) {
            givenUp.push(...answers(turn.before, index).filter((answer) => "ask" in answer));
          }
        });
      }),
    );
  });
});

/**
 * The turns in which a parked stream was taken up again: where it had stopped, and where it goes on
 * from. A stream that is taken up always has work ahead of it.
 */
function takenUp(turns: readonly Turn[]): { at: Steady; after: Steady; asksGatesAgain: boolean }[] {
  return turns.flatMap(({ before, command, events, after }) => {
    if (command.type !== "ResumeStream" || events.length === 0 || before.status !== "parked") return [];
    if (!isUnfinished(after) || after.status === "stopping") {
      throw new Error(`A stream was taken up into ${after.status}.`);
    }
    const asksGatesAgain = events.some(
      (event) => event.type === "StreamResumed" && event.outsideTry?.asksAgain === "gates",
    );
    return [{ at: before.at, after, asksGatesAgain }];
  });
}

const STATUS_OF_REFUSED_ROUND = {
  step: "verifying",
  change: "checking",
  integration: "reverifying",
  entry: "proving",
} as const;

function listStatusesAfterTakenUp(stopped: Steady, asksGatesAgain: boolean): string[] {
  const round = "refusedRound" in stopped ? stopped.refusedRound : undefined;
  if (asksGatesAgain && round !== undefined) {
    const hasOtherRoundLeft = "unheldBeside" in round;
    return [hasOtherRoundLeft ? "reverifying" : STATUS_OF_REFUSED_ROUND[round.purpose]];
  }
  return [stopped.status, stopped.status === "planning" ? "queued" : "ready"];
}

const planOf = (state: Steady) => ("plan" in state ? state.plan : undefined);
const stepOf = (state: Steady) => ("step" in state ? state.step : undefined);
const spendingOf = (state: Steady) => ("spentMicroUsd" in state ? state.spentMicroUsd : undefined);

describe("a stream that is taken up again, whatever stopped it", () => {
  it("has work ahead of it, and lost nothing: what it spent, its plan and its step are as they were", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        for (const { at, after } of takenUp(walk(steps, limits, picks, true))) {
          expect(spendingOf(after)).toBe(spendingOf(at));
          expect(askOf(after)).toBeGreaterThanOrEqual(askOf(at));
          expect(planOf(after)).toEqual(planOf(at));
          expect(stepOf(after)).toBe(stepOf(at));
        }
      }),
    );
  });

  it("goes back to wait for a start, or waits again for exactly what it waited for, or for the refused round that a try asks for", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        for (const { at, after, asksGatesAgain } of takenUp(walk(steps, limits, picks, true))) {
          expect(listStatusesAfterTakenUp(at, asksGatesAgain)).toContain(after.status);
        }
      }),
    );
  });

  it("is one that was parked and whose change is not above what its request lets into the trunk, whatever it spent, unless the command is a try of a cause outside", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        for (const { before, command, events } of walk(steps, limits, picks, true)) {
          if (command.type !== "ResumeStream" || command.outsideTryBecause !== undefined) continue;
          const isTakenUp = before.status === "parked" && !needsAuthorization(before);
          expect(events.map(({ type }) => type)).toEqual(isTakenUp ? ["StreamResumed"] : []);
        }
      }),
    );
  });
});
