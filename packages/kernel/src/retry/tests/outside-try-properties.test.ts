import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { effectsAfter } from "../../effects/effects.ts";
import type { ParkReason } from "../../plan/plan.ts";
import type { StreamEvent } from "../../state/events.ts";
import type { Progress } from "../../state/progress.ts";
import type { StreamState } from "../../state/state.ts";
import { choices, plan, policy } from "../../testing/arbitraries.ts";
import {
  outsideTriesSaidBy,
  outsideTry,
  walkOutsideCausesOfOwedRound,
  walkThroughOutsideCauses,
} from "../../testing/outside-tries.ts";
import { apply, type Turn } from "../../testing/walk.ts";

const WALKS = { numRuns: 300 };
const WALKS_FROM_ONE_SEED = { ...WALKS, seed: 1 };

type Account = {
  readonly tries: number;
  readonly stoppedFor: ParkReason | undefined;
  readonly attemptJudged: number | undefined;
};

const NOTHING_YET: Account = { tries: 0, stoppedFor: undefined, attemptJudged: undefined };

function accountAfter(account: Account, event: StreamEvent): Account {
  switch (event.type) {
    case "StepSealed":
    case "StreamReplanned":
      return { ...account, tries: 0 };
    case "StreamParked":
      return { ...account, stoppedFor: account.stoppedFor ?? event.reason };
    case "StreamResumed": {
      const isStartedOver = event.outsideTry === undefined && account.stoppedFor === "blocked_outside";
      const tries = isStartedOver ? 0 : account.tries + (event.outsideTry === undefined ? 0 : 1);
      return { ...account, stoppedFor: undefined, tries };
    }
    case "StreamAuthorized":
      return { ...account, stoppedFor: undefined };
    case "RunSucceeded":
      return { ...account, attemptJudged: event.attempt };
    default:
      return account;
  }
}

function progressIn(state: StreamState): Progress {
  const at = state.status === "parked" ? state.at : state;
  if (!("plan" in at)) throw new Error(at.status);
  return at;
}

function listTriesOf(turns: readonly Turn[]) {
  let account = NOTHING_YET;
  return turns.flatMap((turn) => {
    account = turn.events.reduce(accountAfter, account);
    const { attemptJudged, tries } = account;
    return outsideTriesSaidBy(turn.events).map((said) => ({ ...turn, ...said, attemptJudged, tries }));
  });
}

const COUNTED_ANEW = ["ask", "lastAsk", "doubts", "unheld", "movement", "outsideTries", "refusedRound"];
const LEFT_BY_LAST_RUN = ["session", "feedback", "interrupted", "startsClean", "spentMicroUsd"];
const TOLD_BESIDE_ROUND = [
  "comparedWithTrunk",
  "otherHolds",
  "partOfBoros",
  "urgent",
  "wasRequestCalledInvalid",
];
const CHANGED_SINCE_ROUND_WAS_ASKED: ReadonlySet<string> = new Set([
  ...COUNTED_ANEW,
  ...LEFT_BY_LAST_RUN,
  ...TOLD_BESIDE_ROUND,
]);

function leaveOutWhatChangedSince(round: StreamState): object {
  return Object.fromEntries(
    Object.entries(round).filter(([field]) => !CHANGED_SINCE_ROUND_WAS_ASKED.has(field)),
  );
}

function listRoundsGoneBackTo(turns: readonly Turn[]) {
  let asked: StreamState | undefined;
  return turns.flatMap(({ before, events, after }) => {
    if (events.some(({ type }) => type === "GatesFailed")) asked = before;
    const isBackAtGates = outsideTriesSaidBy(events).some(({ asksAgain }) => asksAgain === "gates");
    return isBackAtGates && asked !== undefined ? [{ asked, tried: after }] : [];
  });
}

async function forEveryWalk(judge: (turns: readonly Turn[]) => void): Promise<void> {
  await fc.assert(
    fc.property(plan, policy, choices, (steps, limits, picks) => {
      judge(walkThroughOutsideCauses(steps, limits, picks));
    }),
    WALKS,
  );
}

describe("a stream stopped from outside, whatever is asked of it and in whatever order", () => {
  it("is never tried more often than its policy says since it last made progress, and each try says its number", async () => {
    await forEveryWalk((turns) => {
      for (const { number, tries, policy: limits } of listTriesOf(turns)) {
        expect(number).toBe(tries);
        expect(number).toBeLessThanOrEqual(limits.outsideTries.times);
      }
    });
  });

  it("loses no sealed step, keeps its plan and what it spent, and is back at the attempt that was refused", async () => {
    await forEveryWalk((turns) => {
      for (const { asksAgain, before, events, after, attemptJudged } of listTriesOf(turns)) {
        const [stopped, tried] = [progressIn(before), progressIn(after)];
        const { plan: steps, step, allSealed, outsideOfSteps, spentMicroUsd } = stopped;
        expect(tried).toMatchObject({ step, allSealed, outsideOfSteps, spentMicroUsd });
        expect(tried.plan).toBe(steps);
        expect(tried.attempt).toBe(asksAgain === "gates" ? attemptJudged : stopped.attempt);
        const { effects } = effectsAfter(before, events);
        expect(effects.some(({ kind }) => kind === "ExecuteRun")).toBe(false);
        expect(effects).toHaveLength(asksAgain === "gates" ? 1 : 0);
      }
    });
  });

  it("is back at the round that was refused as it was asked, whatever the refusal and the runs after it changed", async () => {
    const wentBackTo = new Set<string>();
    const drawn = await fc.sample(fc.tuple(plan, policy, choices), WALKS_FROM_ONE_SEED);
    for (const [steps, limits, picks] of drawn) {
      for (const walkOutside of [walkThroughOutsideCauses, walkOutsideCausesOfOwedRound]) {
        for (const { asked, tried } of listRoundsGoneBackTo(walkOutside(steps, limits, picks))) {
          expect(leaveOutWhatChangedSince(tried)).toStrictEqual(leaveOutWhatChangedSince(asked));
          wentBackTo.add("oncePassed" in asked ? `checking before the ${asked.oncePassed}` : asked.status);
        }
      }
    }
    expect(wentBackTo).toContain("checking before the trunk");
    expect(wentBackTo).toContain("checking before the assessment");
    expect(wentBackTo).toContain("verifying");
  });

  it("is met by these walks at its gates and at a run, for a first try and for a later one of each", async () => {
    const drawn = await fc.sample(fc.tuple(plan, policy, choices), WALKS_FROM_ONE_SEED);
    const met = drawn.flatMap(([steps, limits, picks]) =>
      listTriesOf(walkThroughOutsideCauses(steps, limits, picks)).map(
        ({ asksAgain, number }) => `${number > 1 ? "later" : "first"} by ${asksAgain}`,
      ),
    );
    expect(new Set(met)).toEqual(
      new Set(["first by gates", "later by gates", "first by run", "later by run"]),
    );
  });

  it("is tried in no other state than parked now for that", async () => {
    await forEveryWalk((turns) => {
      for (const { after, policy: limits } of turns) {
        if (after.status === "parked" && after.reason === "blocked_outside") continue;
        expect(apply(after, outsideTry, limits).events).toEqual([]);
      }
    });
  });
});
