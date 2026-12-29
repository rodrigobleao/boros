import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { EffectSchema } from "../effects/effects.ts";
import { type Finding, FindingSchema } from "../plan/run.ts";
import { PolicySchema } from "../policy/policy.ts";
import { type StreamCommand, StreamCommandSchema } from "../state/commands.ts";
import { StreamEventSchema } from "../state/events.ts";
import { choices, plan, policy, TEST_POLICY } from "../testing/arbitraries.ts";
import {
  changed,
  effectsOfTurn,
  ONE_STEP,
  passed,
  planned,
  ran,
  rejected,
  sealed,
  start,
  told,
} from "../testing/telling.ts";
import { askOf, FINDING, type Turn, usageAt, walk } from "../testing/walk.ts";

const NEEDS_CURRENT_TRUNK: Finding = { ...FINDING, needsCurrentTrunk: true };
const WITH_AND_WITHOUT_THE_FIELD: [string, Finding][] = [
  ["says nothing of the trunk", FINDING],
  ["needs the trunk as it is now", NEEDS_CURRENT_TRUNK],
];

const rescue = { runtime: "claude", model: "the-strongest" };
const TWO_ROUNDS_AND_RESCUE = PolicySchema.parse({
  ...TEST_POLICY,
  routes: { ...TEST_POLICY.routes, rescue },
  review: { fromTier: "T0", maxRounds: 2 },
});

const rejectedFor = (finding: Finding) => ({
  ...rejected,
  outcome: { kind: "rejected", findings: [finding] },
});
const workDone = [{ ...ran, session: "worker" }, passed, sealed, changed()];

function rejectedInRound(round: number, finding: Finding): Turn {
  const earlier = Array.from({ length: round - 1 }, () => [rejectedFor(finding), start, ...workDone]).flat();
  const first = planned(TWO_ROUNDS_AND_RESCUE, ONE_STEP);
  return told(TWO_ROUNDS_AND_RESCUE, first, start, ...workDone, ...earlier, rejectedFor(finding));
}

describe("whether the repair of a finding needs the trunk as it is now", () => {
  it("is said by its presence alone: a finding written before the field reads as it was, and nothing but true is taken", () => {
    expect(FindingSchema.parse(FINDING)).toStrictEqual(FINDING);
    expect(FindingSchema.parse(NEEDS_CURRENT_TRUNK)).toStrictEqual(NEEDS_CURRENT_TRUNK);
    for (const wrong of [false, "true", 1, null]) {
      const read = FindingSchema.safeParse({ ...FINDING, needsCurrentTrunk: wrong });
      expect(read.success, String(wrong)).toBe(false);
    }
  });

  it.each(WITH_AND_WITHOUT_THE_FIELD)(
    "reaches the next run as the reviewer said it, when the finding %s",
    (_what, finding) => {
      const refused = rejectedInRound(1, finding);
      const next = told(TWO_ROUNDS_AND_RESCUE, refused.after, start);
      const feedback = { kind: "review_rejected", findings: [finding] };

      expect(StreamCommandSchema.parse(refused.command)).toStrictEqual({
        ...rejectedFor(finding),
        ask: askOf(refused.before),
      });
      expect(refused.events.map((event) => StreamEventSchema.parse(event))).toStrictEqual([
        { type: "ReviewRejected", round: 1, findings: [finding], usage: usageAt(1) },
        {
          type: "StepRetryGranted",
          step: 0,
          attempt: 1,
          feedback,
          rescue: false,
          clean: false,
          newSession: false,
        },
      ]);
      expect(effectsOfTurn(next).map((effect) => EffectSchema.parse(effect))).toStrictEqual([
        {
          kind: "ExecuteRun",
          ask: askOf(next.after),
          step: 0,
          attempt: 1,
          title: "Add the file",
          instructions: "Write it.",
          intent: "a request",
          steps: 1,
          route: TEST_POLICY.routes.implement,
          continues: { interrupted: false, feedback, session: "worker" },
        },
      ]);
    },
  );
});

describe("a review that refuses with a finding", () => {
  it.each(WITH_AND_WITHOUT_THE_FIELD)(
    "that %s spends one round and no attempt when the same hands try again",
    (_what, finding) => {
      const { events, after } = rejectedInRound(1, finding);
      expect(events).toHaveLength(2);
      expect(events[1]).toMatchObject({ type: "StepRetryGranted", attempt: 1, rescue: false, clean: false });
      expect(after).toMatchObject({ status: "ready", attempt: 1, reviewRound: 1, rescued: false });

      const readAgain = told(TWO_ROUNDS_AND_RESCUE, after, start, ...workDone);
      expect(readAgain.after).toMatchObject({ status: "reviewing", attempt: 1, reviewRound: 2 });
    },
  );

  it.each(WITH_AND_WITHOUT_THE_FIELD)(
    "that %s goes to the rescue after the last round of the policy, and is parked after that",
    (_what, finding) => {
      const { events, after } = rejectedInRound(2, finding);
      expect(events).toHaveLength(2);
      expect(events[1]).toMatchObject({ type: "StepRetryGranted", attempt: 1, rescue: true, clean: false });
      expect(after).toMatchObject({ status: "ready", attempt: 1, reviewRound: 2, rescued: true });

      expect(rejectedInRound(3, finding).events).toMatchObject([
        { type: "ReviewRejected", round: 3 },
        { type: "StreamParked", reason: "review_not_converging" },
      ]);
    },
  );
});

const SAME_WALKS_EVERY_TIME = { numRuns: 300, seed: 1 };

const policyThatReadsEveryChange = policy.map((limits) =>
  PolicySchema.parse({
    ...limits,
    budget: { streamUsd: 500 },
    review: { ...limits.review, fromTier: "T0" },
    gates: { rerunsOnFailure: 0 },
  }),
);

const withTheField = (finding: Finding): Finding => ({ ...finding, needsCurrentTrunk: true });
const withoutTheField = ({ needsCurrentTrunk: _left, ...finding }: Finding): Finding => finding;

function findingEach(change: (finding: Finding) => Finding) {
  return (command: StreamCommand): StreamCommand =>
    command.type === "ReportReview" && command.outcome.kind === "rejected"
      ? { ...command, outcome: { kind: "rejected", findings: command.outcome.findings.map(change) } }
      : command;
}

function decidedLeavingTheFieldOut(turn: Turn): unknown {
  const decided = { events: turn.events, after: turn.after, effects: effectsOfTurn(turn) };
  return JSON.parse(JSON.stringify(decided, (key, held) => (key === "needsCurrentTrunk" ? undefined : held)));
}

describe("a stream whose reviews say that a repair needs the trunk as it is now", () => {
  it("takes the same rungs, attempts and rounds as one whose reviews do not say it, and asks for the same work", async () => {
    const afterRejection = new Set<string>();
    await fc.assert(
      fc.property(plan, policyThatReadsEveryChange, choices, (steps, limits, picks) => {
        const saying = walk(steps, limits, picks, true, findingEach(withTheField));
        const silent = walk(steps, limits, picks, true, findingEach(withoutTheField));
        expect(saying.map(decidedLeavingTheFieldOut)).toEqual(silent.map(decidedLeavingTheFieldOut));
        for (const { events } of saying) {
          const [first, next] = events;
          if (first?.type !== "ReviewRejected" || next === undefined) continue;
          expect(first.findings.every(({ needsCurrentTrunk }) => needsCurrentTrunk)).toBe(true);
          afterRejection.add(
            next.type === "StepRetryGranted" ? `${next.type}, rescue ${next.rescue}` : next.type,
          );
        }
      }),
      SAME_WALKS_EVERY_TIME,
    );
    expect([...afterRejection].sort()).toEqual([
      "ReplanningStarted",
      "StepRetryGranted, rescue false",
      "StepRetryGranted, rescue true",
      "StreamParked",
    ]);
  });
});
