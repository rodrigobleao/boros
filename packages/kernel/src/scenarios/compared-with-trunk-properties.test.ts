import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { isWorkTouchedByTrunk, joinComparisons } from "../comparison/trunk-comparison.ts";
import { decide } from "../decide/decide.ts";
import { evolve } from "../evolve/evolve.ts";
import type { StreamState } from "../state/state.ts";
import { plan, policyWithLadderSoonAtItsEnd, TEST_POLICY } from "../testing/arbitraries.ts";
import { effectsOfTurn, planned, told } from "../testing/telling.ts";
import { leaveOutTrunkCompared, trunkComparedAt } from "../testing/trunk-comparisons.ts";
import { walkFrom } from "../testing/walk.ts";

const HAVE_NO_SESSION_NEXT: readonly string[] = [
  "verifying",
  "sealing",
  "checking",
  "assessing",
  "reviewing",
  "integrating",
  "reverifying",
  "proving",
];

const picksOfLongWalks = fc.array(fc.nat(), { minLength: 40, maxLength: 120, size: "max" });
const drawnWalks = (
  await fc.sample(fc.tuple(plan, policyWithLadderSoonAtItsEnd, picksOfLongWalks), { numRuns: 400, seed: 11 })
).map(([steps, limits, picks]) => {
  const from = told(limits, planned(limits, steps), trunkComparedAt(0)).after;
  return { from, turns: walkFrom(from, steps, limits, picks, true) };
});
const drawnTurns = drawnWalks.flatMap(({ turns }) => turns);

const unansweredOf = (state: StreamState) => state.comparedWithTrunk?.unanswered;

describe("what entered the trunk, kept by a stream that walks anywhere", () => {
  it("is never lost by anything else that happens, and is there through each way its work may stop or change", () => {
    const keptThrough = new Set<string>();
    for (const { before, events, after } of drawnTurns) {
      if (events.some(({ type }) => type === "TrunkCompared")) continue;
      expect(after.comparedWithTrunk).toBe(before.comparedWithTrunk);
      if (unansweredOf(before) !== undefined) for (const { type } of events) keptThrough.add(type);
    }
    expect([...keptThrough]).toEqual(
      expect.arrayContaining([
        "StreamParked",
        "StreamResumed",
        "RunFailed",
        "RunPostponed",
        "RunSucceeded",
        "StreamReplanned",
        "ReviewPassed",
        "ReviewRejected",
        "StepRetryGranted",
        "StepRunForTrunkGranted",
      ]),
    );
  });

  it("changes nothing else of the stream when it is said, asks for nothing, and joins what was there", () => {
    let joined = 0;
    for (const turn of drawnTurns) {
      const { before, command, events, after } = turn;
      if (command.type !== "RecordTrunkCompared") continue;
      expect(leaveOutTrunkCompared(after)).toStrictEqual(leaveOutTrunkCompared(before));
      expect(effectsOfTurn(turn)).toEqual([]);
      const [event] = events;
      if (event?.type !== "TrunkCompared") continue;
      const { type: _type, ...said } = event;
      const known = unansweredOf(before);
      expect(unansweredOf(after)).toStrictEqual(known === undefined ? said : joinComparisons(known, said));
      if (known !== undefined) joined += 1;
    }
    expect(joined).toBeGreaterThan(0);
  });

  it("is said once of each trunk", () => {
    let saidAgain = 0;
    for (const { from, turns } of drawnWalks) {
      const trunks = turns.flatMap(({ events }) =>
        events.flatMap((event) => (event.type === "TrunkCompared" ? [event.to] : [])),
      );
      expect(new Set(trunks).size).toBe(trunks.length);
      const last = turns.at(-1)?.after ?? from;
      for (const to of last.comparedWithTrunk?.upTo ?? []) {
        const decision = decide(last, { ...trunkComparedAt(0), to }, TEST_POLICY);
        expect(decision.ok ? decision.value : []).toEqual([]);
        saidAgain += 1;
      }
    }
    expect(saidAgain).toBeGreaterThan(0);
  });

  it("gives a run to a stream with no session next that it touches, and to no other", () => {
    const answers = { granted: 0, refused: 0 };
    for (const { after, policy } of drawnTurns) {
      if (!("ask" in after)) continue;
      const unanswered = unansweredOf(after);
      const isGiven =
        HAVE_NO_SESSION_NEXT.includes(after.status) &&
        unanswered !== undefined &&
        isWorkTouchedByTrunk(unanswered);
      const decision = decide(after, { type: "ReportTrunkTouchesWork", ask: after.ask }, policy);
      expect(decision.ok && decision.value.length > 0).toBe(isGiven);
      answers[isGiven ? "granted" : "refused"] += 1;
    }
    expect(Math.min(answers.granted, answers.refused)).toBeGreaterThan(0);
  });

  it("is given no run by an event that comes while a session works for it, is next, or it is over", () => {
    const granted = { type: "StepRunForTrunkGranted", step: 0, attempt: 1 } as const;
    const granting = new Map(drawnTurns.map(({ after }) => [after.status, after]));
    for (const [status, state] of granting)
      expect(evolve(state, granted).status).toBe(
        HAVE_NO_SESSION_NEXT.includes(status) ? "ready" : "inconsistent",
      );
    expect([...granting.keys()]).toEqual(
      expect.arrayContaining(["running", "diagnosing", "replanning", "analyzing", "parked", "merged"]),
    );
  });

  it("leaves a log that says nothing of it with the same states as before, and no word of it", () => {
    for (const { from, turns } of drawnWalks) {
      const events = turns.flatMap((turn) => turn.events);
      const without = events
        .filter(({ type }) => type !== "TrunkCompared")
        .reduce(evolve, leaveOutTrunkCompared(from));
      expect(without).not.toHaveProperty("comparedWithTrunk");
      expect(without).toStrictEqual(leaveOutTrunkCompared(events.reduce(evolve, from)));
    }
  });
});
