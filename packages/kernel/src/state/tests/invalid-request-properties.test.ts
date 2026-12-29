import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { holdsInForce } from "../../scheduling/schedule.ts";
import { StreamIdSchema } from "../../shared/ids.ts";
import { plan, policy } from "../../testing/arbitraries.ts";
import { instantAt, type Turn, walk } from "../../testing/walk.ts";
import type { StreamState } from "../state.ts";

const SAME_WALKS_EVERY_TIME = { numRuns: 600, seed: 1 };
const STARTS_OVER: readonly string[] = ["StreamPlanned", "StreamReplanned", "StreamResumed"];

const choices = fc.array(fc.nat(), { maxLength: 120, size: "max" });

function hasRequestCalledInvalid({ events }: Turn): boolean {
  return events.some(({ type }) => type === "RequestCalledInvalid");
}

function startsStepOver({ events, after }: Turn): boolean {
  const isNextStep = events.some(({ type }) => type === "StepSealed") && after.status === "ready";
  return isNextStep || events.some(({ type }) => STARTS_OVER.includes(type));
}

function numberInvalidRequestsOfEachStep(turns: readonly Turn[]) {
  let inItsStep = 0;
  return turns.flatMap((turn) => {
    if (startsStepOver(turn)) inItsStep = 0;
    if (!hasRequestCalledInvalid(turn)) return [];
    inItsStep += 1;
    return [{ turn, inItsStep }];
  });
}

function whereItStands(state: StreamState): StreamState {
  return state.status === "parked" ? state.at : state;
}

function whatPolicyGaveAndIsLeft(state: StreamState): object {
  const { failures, replans, runsWithoutTurnInARow, passedTimeLimit } = Object(state);
  const { step, attempt, reviewRound, rescued, contender, diagnosis, startsClean } = Object(state);
  const rungs = { rescued, contender, diagnosis, startsClean, replans, passedTimeLimit };
  return { step, attempt, reviewRound, failures, runsWithoutTurnInARow, ...rungs };
}

function holdsKnownTo(state: StreamState): readonly unknown[] {
  return holdsInForce([{ id: StreamIdSchema.parse("walked"), state }], instantAt(0));
}

function holdsKnownBefore(state: StreamState): readonly unknown[] {
  const beforeItsRun = state.status === "running" ? Object(state.holdsBeforeStart).hold : undefined;
  return [...holdsKnownTo(state), beforeItsRun];
}

async function forEveryWalk(judge: (turns: readonly Turn[]) => void) {
  await fc.assert(
    fc.property(plan, policy, choices, (steps, limits, picks) => judge(walk(steps, limits, picks, true))),
    SAME_WALKS_EVERY_TIME,
  );
}

describe("a request that the vendor called invalid, whatever is asked of the stream", () => {
  it("never changes the attempt, a rung of the ladder, the round of review or a count of tries", async () => {
    let reached = 0;
    await forEveryWalk((turns) => {
      for (const { before, after } of turns.filter(hasRequestCalledInvalid)) {
        expect(whatPolicyGaveAndIsLeft(whereItStands(after))).toEqual(whatPolicyGaveAndIsLeft(before));
        reached += 1;
      }
    });
    expect(reached).toBeGreaterThan(0);
  });

  it("never leaves a new hold, and loses none that the stream knew", async () => {
    let known = 0;
    await forEveryWalk((turns) => {
      for (const { before, after } of turns.filter(hasRequestCalledInvalid)) {
        const kept = holdsKnownTo(whereItStands(after));
        expect(holdsKnownBefore(before)).toEqual(expect.arrayContaining([...kept]));
        expect(kept).toEqual(expect.arrayContaining([...holdsKnownTo(before)]));
        known += kept.length;
      }
    });
    expect(known).toBeGreaterThan(0);
  });

  it("happens at most twice in a step without a stop: the second one parks the stream, and the first never does", async () => {
    let seconds = 0;
    await forEveryWalk((turns) => {
      for (const { turn, inItsStep } of numberInvalidRequestsOfEachStep(turns)) {
        const types = turn.events.map(({ type }) => type);
        expect([1, 2]).toContain(inItsStep);
        if (inItsStep === 1) expect(types).toEqual(["RequestCalledInvalid"]);
        else {
          expect(types).toEqual(["RequestCalledInvalid", "StreamParked"]);
          expect(turn.after).toMatchObject({ status: "parked", reason: "vendor_refused_request" });
          seconds += 1;
        }
      }
    });
    expect(seconds).toBeGreaterThan(0);
  });

  it("adds what its session consumed to what the stream spent", async () => {
    await forEveryWalk((turns) => {
      for (const { before, command, after } of turns.filter(hasRequestCalledInvalid)) {
        const consumed = "usage" in command ? command.usage.costMicroUsd : 0;
        expect(Object(whereItStands(after)).spentMicroUsd).toBe(Object(before).spentMicroUsd + consumed);
      }
    });
  });
});
