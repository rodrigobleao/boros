import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { Plan } from "../../plan/plan.ts";
import { type Policy, PolicySchema } from "../../policy/policy.ts";
import type { Held } from "../../policy/request.ts";
import { StreamIdSchema } from "../../shared/ids.ts";
import { ABSENT } from "../../state/state.ts";
import { choices, plan, policy, TEST_POLICY } from "../../testing/arbitraries.ts";
import { isToldBesideWork, leaveOutUrgency } from "../../testing/asked-by-nothing.ts";
import { fullPlanOf } from "../../testing/limits.ts";
import { effectsOfTurn, plannedAs, start, told } from "../../testing/telling.ts";
import { apply, type Turn, walk } from "../../testing/walk.ts";
import { countStepsOfPartsWhenDivided } from "../decide-planning.ts";

const walkOfAnyPlan = fc.tuple(plan, policy, choices);

const SAME_WALKS_EVERY_TIME = { numRuns: 1_500, seed: 1 };

const divisionsIn = ({ events }: Turn) =>
  events.flatMap((event) => (event.type === "StreamDivided" ? [event] : []));

const isPlannedIn = ({ events }: Turn) => events.some(({ type }) => type === "StreamPlanned");

type SaidOfParts = {
  readonly parts: readonly string[];
  readonly stepsOfParts?: readonly number[] | undefined;
};

function expectFewestPartsThatHold(plan: Plan, limits: Policy, { parts, stepsOfParts = [] }: SaidOfParts) {
  const limit = limits.maxStepsPerStream ?? 0;
  const rest = [...plan];
  const cut = stepsOfParts.map((steps) => rest.splice(0, steps));
  expect(rest).toEqual([]);
  expect(cut.flat()).toEqual(plan);
  for (const steps of stepsOfParts) {
    expect(steps).toBeGreaterThan(0);
    expect(steps).toBeLessThanOrEqual(limit);
  }
  expect((stepsOfParts.length - 1) * limit).toBeLessThan(plan.length);
  expect(parts).toHaveLength(stepsOfParts.length);
  expect(new Set(parts).size).toBe(parts.length);
}

const INTENT = "Sell books.";
const LONGEST_PLAN = 20;
const HIGHEST_LIMIT = 5;
const everyNumberUpTo = (highest: number) => Array.from({ length: highest }, (_, index) => index + 1);
const ownStream = StreamIdSchema.parse("sell-books");

const WAYS_TO_A_PLAN = [
  {
    way: "that a request brought",
    plannedIn: (limits: Held, steps: Plan) =>
      apply(ABSENT, { type: "PlanStream", intent: INTENT, plan: steps }, limits),
  },
  {
    way: "that a planner wrote",
    plannedIn: (limits: Held, steps: Plan) => {
      const opened = apply(ABSENT, { type: "OpenStream", intent: INTENT }, limits).after;
      return told(limits, opened, start, plannedAs(steps));
    },
  },
];

describe.each(WAYS_TO_A_PLAN)("a plan $way", ({ plannedIn }) => {
  it.each(everyNumberUpTo(HIGHEST_LIMIT))(
    "of 1 to 20 steps under a limit of %s is whole within it, and over it is cut into the fewest parts, with every step once and in order",
    (maxStepsPerStream) => {
      const limits = {
        ...PolicySchema.parse({ ...TEST_POLICY, maxStepsPerStream }),
        streamNames: { ownStream, existingStreams: new Set([ownStream]) },
      };
      for (const count of everyNumberUpTo(LONGEST_PLAN)) {
        const steps = fullPlanOf(count);
        const divisions = divisionsIn(plannedIn(limits, steps));
        expect(divisions).toHaveLength(count > maxStepsPerStream ? 1 : 0);
        for (const division of divisions) expectFewestPartsThatHold(steps, limits, division);
      }
    },
  );
});

describe("a stream, whatever is asked of it and in whatever order", () => {
  it("is divided exactly when its plan is over the limit, into the fewest parts that hold it, each with a name of its own", async () => {
    await fc.assert(
      fc.property(walkOfAnyPlan, ([steps, limits, picks]) => {
        const isOverLimit = limits.maxStepsPerStream !== undefined && steps.length > limits.maxStepsPerStream;
        for (const turn of walk(steps, limits, picks, true)) {
          const divisions = divisionsIn(turn);
          expect(divisions).toHaveLength(isPlannedIn(turn) && isOverLimit ? 1 : 0);
          for (const { parts, stepsOfParts } of divisions) {
            expect(turn.after).toStrictEqual({ status: "divided", parts });
            expectFewestPartsThatHold(steps, limits, { parts, stepsOfParts });
          }
        }
      }),
    );
  });

  it("has the steps of its parts told before every division as the division says them, and before no other thing that happens", async () => {
    await fc.assert(
      fc.property(walkOfAnyPlan, ([steps, limits, picks]) => {
        for (const turn of walk(steps, limits, picks, true)) {
          if (turn.events.length === 0) continue;
          const stepsOfParts = countStepsOfPartsWhenDivided(turn.before, turn.command, limits);
          expect(stepsOfParts).toEqual(divisionsIn(turn)[0]?.stepsOfParts);
        }
      }),
    );
  });

  it("asks for nothing once it is divided, and never moves again: it is told only of processes that were ended and of its urgency", async () => {
    await fc.assert(
      fc.property(walkOfAnyPlan, ([steps, limits, picks]) => {
        for (const turn of walk(steps, limits, picks, true)) {
          if (turn.after.status === "divided") expect(effectsOfTurn(turn)).toEqual([]);
          if (turn.before.status !== "divided") continue;
          expect(turn.events.length === 0 || isToldBesideWork(turn.command)).toBe(true);
          expect(leaveOutUrgency(turn.after)).toStrictEqual(leaveOutUrgency(turn.before));
        }
      }),
    );
  });

  it("is walked to a division from a plan brought and from one planned, and told to go on after both", async () => {
    const turns = (await fc.sample(walkOfAnyPlan, SAME_WALKS_EVERY_TIME)).flatMap(([steps, limits, picks]) =>
      walk(steps, limits, picks, true),
    );
    const dividedBy = turns.filter((turn) => divisionsIn(turn).length > 0).map(({ command }) => command.type);
    expect([...new Set(dividedBy)].sort()).toEqual(["PlanStream", "ReportPlan"]);
    const toldAfter = turns
      .filter(({ before }) => before.status === "divided")
      .map(({ command }) => command.type);
    expect([...new Set(toldAfter)]).toEqual(
      expect.arrayContaining(["CancelStream", "ResumeStream", "AuthorizeStream", "StartWork", "PlanStream"]),
    );
  });
});
