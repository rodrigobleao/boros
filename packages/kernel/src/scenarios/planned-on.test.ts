import { describe, expect, it } from "vitest";
import { evolve } from "../evolve/evolve.ts";
import { CommitIdSchema } from "../plan/plan.ts";
import type { StreamEvent } from "../state/events.ts";
import { ABSENT, type StreamState } from "../state/state.ts";
import { TEST_POLICY } from "../testing/arbitraries.ts";
import {
  FORECAST_OF_TEST_POLICY,
  plannedAs,
  start,
  stoppedPlan,
  TWO_STEPS,
  told,
} from "../testing/telling.ts";
import { apply, usageAt } from "../testing/walk.ts";

const INTENT = "Sell books.";
const plannedOn = CommitIdSchema.parse("4c7e1a90b2d35f68a1c04e7b9d2f6358a0b1c7de");

const planning = (): StreamState =>
  told(TEST_POLICY, apply(ABSENT, { type: "OpenStream", intent: INTENT }, TEST_POLICY).after, start).after;

const WAYS_TO_A_PLAN = [
  {
    way: "that a planner reported",
    before: planning(),
    planWith: (more: object) => told(TEST_POLICY, planning(), { ...plannedAs(TWO_STEPS), ...more }).events,
    alsoRecorded: { assumptions: [], usage: usageAt(1) },
  },
  {
    way: "that opens a part of a divided one",
    before: ABSENT,
    planWith: (more: object) =>
      apply(ABSENT, { type: "PlanStream", intent: INTENT, plan: TWO_STEPS, ...more }, TEST_POLICY).events,
    alsoRecorded: {},
  },
];

describe.each(WAYS_TO_A_PLAN)("a plan $way", ({ before, planWith, alsoRecorded }) => {
  const planned = {
    type: "StreamPlanned",
    intent: INTENT,
    plan: TWO_STEPS,
    ...alsoRecorded,
    forecast: FORECAST_OF_TEST_POLICY,
  };
  const foldFrom = (events: readonly StreamEvent[]) => events.reduce(evolve, before);

  it("is recorded with the commit of the trunk it was made on when that is said, and with none when it is not", () => {
    expect(planWith({ plannedOn })).toStrictEqual([{ ...planned, plannedOn }]);
    expect(planWith({})).toStrictEqual([planned]);
  });

  it("folds to the same state with that commit as without it, as in an older log", () => {
    const withoutCommit = foldFrom(planWith({}));
    expect(withoutCommit.status).toBe("ready");
    expect(foldFrom(planWith({ plannedOn }))).toStrictEqual(withoutCommit);
  });
});

describe("a planning that gave no plan", () => {
  it("records no commit of the trunk, though its report says one", () => {
    const { events } = told(TEST_POLICY, planning(), { ...stoppedPlan, plannedOn });
    expect(events.map(({ type }) => type)).toEqual(["PlanningFailed"]);
    expect(events[0]).not.toHaveProperty("plannedOn");
  });
});
