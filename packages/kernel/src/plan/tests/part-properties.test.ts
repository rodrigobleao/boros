import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { StreamCommand } from "../../state/commands.ts";
import type { StreamEvent } from "../../state/events.ts";
import type { StreamState } from "../../state/state.ts";
import { carryingEveryPlanWhole, choices, plan, policy, streamId } from "../../testing/arbitraries.ts";
import { effectsOfTurn } from "../../testing/telling.ts";
import { type Turn, walk } from "../../testing/walk.ts";
import { MAX_PARTS_OF_REQUEST, type PartOfRequest, PartOfRequestSchema } from "../part.ts";
import { MAX_STEPS } from "../plan.ts";
import type { Feedback } from "../run.ts";

const part = fc
  .record({
    original: streamId,
    number: fc.integer({ min: 1, max: MAX_PARTS_OF_REQUEST }),
    more: fc.nat({ max: MAX_PARTS_OF_REQUEST }),
  })
  .map(({ original, number, more }) => ({
    original,
    number,
    count: Math.min(MAX_PARTS_OF_REQUEST, Math.max(2, number + more)),
  }))
  .map((raw) => PartOfRequestSchema.parse(raw));

const walkOfPart = fc.tuple(plan, policy, choices, part);

const SAME_WALKS_EVERY_TIME = { numRuns: 1_000, seed: 1 };

const END_OF_REFUSED_NEW_PLAN_AFTER: Record<Feedback["kind"], StreamEvent["type"]> = {
  run_failed: "AnalystAskedAtLadderEnd",
  past_limit: "AnalystAskedAtLadderEnd",
  gate_failed: "AnalystAskedAtLadderEnd",
  conflict: "AnalystAskedAtLadderEnd",
  change_refused: "AnalystAskedAtLadderEnd",
  out_of_reach: "StreamParked",
  review_rejected: "StreamParked",
  broken_after_rebase: "StreamParked",
  asked_by_analyst: "StreamParked",
};

const openedAs = (own: PartOfRequest) => (command: StreamCommand) =>
  command.type === "PlanStream" ? { ...command, part: own } : command;

function withoutPart({ part: _, ...rest }: StreamState): object {
  return rest;
}

const effectsThatTellThePart = (turn: Turn) =>
  effectsOfTurn(turn).filter(
    (effect) =>
      effect.kind === "ExecuteRun" || effect.kind === "ReplanWork" || effect.kind === "ReviewChange",
  );

const newPlansReportedIn = (turns: readonly Turn[]) =>
  turns.flatMap((turn) => {
    const { before, command, events } = turn;
    if (before.status !== "replanning" || events.length === 0) return [];
    if (command.type !== "ReportPlan" || command.outcome.kind !== "planned") return [];
    return [{ ...turn, before, newSteps: command.outcome.plan }];
  });

type NewPlanReported = ReturnType<typeof newPlansReportedIn>[number];

const startedWithItsSteps = ([opened]: readonly Turn[]) => opened?.command.type === "PlanStream";

describe("a stream opened as a part, whatever is asked of it and in whatever order", () => {
  it("says in every state which part it is, and tells every run, every new plan and every review", async () => {
    await fc.assert(
      fc.property(walkOfPart, ([steps, limits, picks, own]) => {
        const turns = walk(steps, limits, picks, true, openedAs(own));
        const expected = startedWithItsSteps(turns) ? own : undefined;
        for (const turn of turns) {
          expect(turn.after.part).toEqual(expected);
          for (const effect of effectsThatTellThePart(turn)) expect(effect.part).toEqual(expected);
        }
      }),
    );
  });

  it("goes the way of a stream that is no part when the policy has no limit, and differs from it only by saying so", async () => {
    await fc.assert(
      fc.property(walkOfPart, ([steps, limits, picks, own]) => {
        const withoutLimit = carryingEveryPlanWhole(limits);
        const asPart = walk(steps, withoutLimit, picks, true, openedAs(own));
        fc.pre(startedWithItsSteps(asPart));
        const asWhole = walk(steps, withoutLimit, picks, true);
        expect(asPart.map(({ after }) => withoutPart(after))).toEqual(asWhole.map(({ after }) => after));
      }),
    );
  });

  it("takes a new plan exactly when it is within the limit and fits the stream, and when one is refused asks its analyst about a failure that ends the attempts, or is parked after any other", async () => {
    await fc.assert(
      fc.property(walkOfPart, ([steps, limits, picks, own]) => {
        const turns = walk(steps, limits, picks, true, openedAs(own));
        fc.pre(startedWithItsSteps(turns));
        const { maxStepsPerStream = MAX_STEPS } = limits;
        for (const { before, newSteps, events } of newPlansReportedIn(turns)) {
          const isWithinLimit = newSteps.length <= maxStepsPerStream;
          const isTaken = isWithinLimit && before.step + newSteps.length <= MAX_STEPS;
          expect(events.map(({ type }) => type)).toEqual(
            isTaken
              ? ["StreamReplanned"]
              : ["ReplanningFailed", END_OF_REFUSED_NEW_PLAN_AFTER[before.failure.kind]],
          );
        }
      }),
    );
  });

  it("is walked through its runs, its reviews, a new plan, both ends of a refused one, a park, a resume and the trunk", async () => {
    const turns = (await fc.sample(walkOfPart, SAME_WALKS_EVERY_TIME)).flatMap(
      ([steps, limits, picks, own]) => {
        const walked = walk(steps, limits, picks, true, openedAs(own));
        return startedWithItsSteps(walked) ? walked : [];
      },
    );
    const statuses = new Set(turns.map(({ after }) => after.status));
    expect([...statuses]).toEqual(
      expect.arrayContaining(["running", "replanning", "reviewing", "stopping", "parked", "merged"]),
    );
    const events = new Set(turns.flatMap((turn) => turn.events.map(({ type }) => type)));
    expect([...events]).toEqual(expect.arrayContaining(["StreamReplanned", "StreamResumed"]));
    const isOverLimit = ({ policy: { maxStepsPerStream = MAX_STEPS }, newSteps }: NewPlanReported) =>
      newSteps.length > maxStepsPerStream;
    const newPlans = newPlansReportedIn(turns);
    expect(new Set(newPlans.map(isOverLimit))).toEqual(new Set([true, false]));
    const refused = newPlans.filter((newPlan) => newPlan.events[0]?.type === "ReplanningFailed");
    expect(new Set(refused.map((newPlan) => newPlan.events.at(-1)?.type))).toEqual(
      new Set(["AnalystAskedAtLadderEnd", "StreamParked"]),
    );
  });
});
