import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { effectsAfter } from "../effects/effects.ts";
import type { Policy } from "../policy/policy.ts";
import { isJoiningBeingRead, isJoiningJudgedByGates } from "../state/evolution.ts";
import type { StreamState } from "../state/state.ts";
import { policyWithLadderSoonAtItsEnd } from "../testing/arbitraries.ts";
import { joined, readyToEnter } from "../testing/joined-clashes.ts";
import { told } from "../testing/telling.ts";
import { type Turn, walkFrom } from "../testing/walk.ts";

const ONE_STEP_OF_WORK = [{ title: "Do the work", instructions: "Do it." }];
const choices = fc.array(fc.nat(), { maxLength: 30, size: "max" });
const drawn = await fc.sample(fc.tuple(policyWithLadderSoonAtItsEnd, choices), { numRuns: 800, seed: 11 });
const walks = drawn.map(([limits, picks]) => walkOfJoining(limits, picks));
const turns = walks.flat();

function walkOfJoining(limits: Policy, picks: number[]): Turn[] {
  const start = told(limits, readyToEnter(), joined).after;
  return walkFrom(start, ONE_STEP_OF_WORK, limits, picks, true);
}

const isUnjudged = (state: StreamState) => isJoiningJudgedByGates(state) || isJoiningBeingRead(state);

function whatJoiningMayNotSpend(state: StreamState) {
  const { attempt, reviewRound, letIn, feedback, openFindings, movement }: Partial<Record<string, unknown>> =
    {
      ...state,
    };
  return { attempt, reviewRound, letIn, feedback, openFindings, movement };
}

describe("a stream with a joining that was not judged, whatever it is told", () => {
  it("asks for nothing but the gates of this machine and the review of the joined places", () => {
    const asked = turns
      .filter(({ after }) => isUnjudged(after))
      .flatMap(({ before, events }) => effectsAfter(before, events).effects)
      .map((effect) => ("purpose" in effect ? `${effect.kind}, ${effect.purpose}` : effect.kind));
    expect([...new Set(asked)].sort()).toEqual(["ReviewChange", "RunGates, integration"]);
  });

  it("goes to the trunk or to the checks at the joined head only by a pass of that review", () => {
    const ended = turns.filter(({ before, after }) => isUnjudged(before) && !isUnjudged(after));
    const entering = ended.filter(
      ({ before, after }) =>
        "head" in before &&
        (after.status === "integrating" || after.status === "reverifying") &&
        after.head === before.head,
    );
    expect(entering.length).toBeGreaterThan(0);
    for (const { before, events } of entering) {
      expect(isJoiningBeingRead(before)).toBe(true);
      expect(events[0]?.type).toBe("ReviewPassed");
    }
  });

  it("is never parked for a refusal, and keeps all but the cost of its review", () => {
    const refusedOrPassed = turns.filter(
      ({ before, command }) =>
        isUnjudged(before) && /^Report(Gates|Review|Local|Integration)/.test(command.type),
    );
    const undone = refusedOrPassed.filter(({ events }) => events.at(-1)?.type === "JoiningUndone");
    expect(undone.length).toBeGreaterThan(0);
    for (const { before, after, events } of refusedOrPassed) {
      const reasons = events.flatMap((event) => (event.type === "StreamParked" ? [event.reason] : []));
      expect(
        ["review_failed", "attempts_exhausted"].filter((reason) => reasons.some((r) => r === reason)),
      ).toEqual([]);
      if (reasons.length > 0) continue;
      expect(whatJoiningMayNotSpend(after)).toEqual(whatJoiningMayNotSpend(before));
    }
  });
});
