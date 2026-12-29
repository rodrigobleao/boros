import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { type Plan, PlanSchema, type Step } from "../../plan/plan.ts";
import { type Policy, PolicySchema } from "../../policy/policy.ts";
import { plan, policy, step } from "../../testing/arbitraries.ts";
import {
  diagnosed,
  gaveUp,
  passed,
  planned,
  plannedAs,
  ran,
  sealed,
  start,
  told,
} from "../../testing/telling.ts";
import { type Turn, walk, walkFrom } from "../../testing/walk.ts";
import type { StreamCommand } from "../commands.ts";
import type { StreamEvent } from "../events.ts";
import type { Progress } from "../progress.ts";
import type { StreamState } from "../state.ts";

const choices = fc.array(fc.nat(), { maxLength: 120, size: "max" });

const plansMadeAgain = fc
  .array(plan, { minLength: 1, maxLength: 3 })
  .map((plans) =>
    plans.map((steps) =>
      PlanSchema.parse(steps.map((drawn) => ({ ...drawn, title: `Planned again: ${drawn.title}` }))),
    ),
  );

const planOfSeveralSteps = fc
  .array(step, { minLength: 2, maxLength: 4 })
  .map((steps) => PlanSchema.parse(steps));

const MOST_TURNS_BEFORE_NEW_PLAN = 40;

function replacePlansInReports(plans: readonly Plan[]): (command: StreamCommand) => StreamCommand {
  return (command) => {
    if (command.type !== "ReportPlan" || command.outcome.kind !== "planned") return command;
    const madeAgain = plans[command.ask % plans.length] ?? command.outcome.plan;
    return { ...command, outcome: { ...command.outcome, plan: madeAgain } };
  };
}

function progressKeptBy(state: StreamState): Progress | undefined {
  switch (state.status) {
    case "absent":
    case "queued":
    case "planning":
    case "merged":
    case "inconsistent":
      return undefined;
    case "parked":
    case "stopping":
      return progressKeptBy(state.at);
    case "ready":
    case "running":
    case "verifying":
    case "diagnosing":
    case "replanning":
    case "analyzing":
    case "sealing":
    case "checking":
    case "assessing":
    case "reviewing":
    case "integrating":
    case "reverifying":
      return state;
  }
}

function spentKeptBy(state: StreamState): number | undefined {
  switch (state.status) {
    case "absent":
    case "merged":
    case "inconsistent":
      return undefined;
    case "parked":
    case "stopping":
      return spentKeptBy(state.at);
    case "queued":
    case "planning":
    case "ready":
    case "running":
    case "verifying":
    case "diagnosing":
    case "replanning":
    case "analyzing":
    case "sealing":
    case "checking":
    case "assessing":
    case "reviewing":
    case "integrating":
    case "reverifying":
      return state.spentMicroUsd;
  }
}

function tellEachInTurn(limits: Policy, state: StreamState, commands: readonly object[]): Turn[] {
  const turns: Turn[] = [];
  for (const command of commands) turns.push(told(limits, turns.at(-1)?.after ?? state, command));
  return turns;
}

function failStepUntilReplanning(limits: Policy, state: StreamState): Turn[] {
  const turns: Turn[] = [];
  let now = state;
  while (
    turns.length < MOST_TURNS_BEFORE_NEW_PLAN &&
    now.status !== "replanning" &&
    now.status !== "parked"
  ) {
    const failing = now.status === "running" ? gaveUp : now.status === "diagnosing" ? diagnosed : start;
    const turn = told(limits, now, failing);
    turns.push(turn);
    now = turn.after;
  }
  return turns;
}

type NewPlanAfterSeals = {
  readonly first: Plan;
  readonly limits: Policy;
  readonly sealedCount: number;
  readonly plans: readonly Plan[];
  readonly picks: readonly number[];
};

function liveThroughNewPlanAfterSeals({
  first,
  limits,
  sealedCount,
  plans,
  picks,
}: NewPlanAfterSeals): Turn[] {
  const sealing = Array.from({ length: sealedCount }, () => [start, ran, passed, sealed]).flat();
  const sealedTurns = tellEachInTurn(limits, planned(limits, first), sealing);
  const failedTurns = failStepUntilReplanning(limits, sealedTurns.at(-1)?.after ?? planned(limits, first));
  const reached = failedTurns.at(-1)?.after;
  expect(reached?.status, "the stream was asked for a new plan").toBe("replanning");
  const replanned = told(limits, reached ?? planned(limits, first), plannedAs(plans[0] ?? first));
  expect(replanned.events[0]?.type, "the stream took the new plan").toBe("StreamReplanned");
  const rest = walkFrom(replanned.after, first, limits, picks, true, replacePlansInReports(plans));
  return [...sealedTurns, ...failedTurns, replanned, ...rest];
}

function sealedStepsAfterEvent(
  sealedSteps: ReadonlyMap<number, Step>,
  before: StreamState,
  event: StreamEvent,
): ReadonlyMap<number, Step> {
  if (event.type === "ReplanningStarted" && event.feedback.kind === "review_rejected") {
    return new Map([...sealedSteps].filter(([index]) => index < event.step));
  }
  const sealedStep = event.type === "StepSealed" ? progressKeptBy(before)?.plan[event.step] : undefined;
  if (event.type !== "StepSealed" || sealedStep === undefined) return sealedSteps;
  return new Map([...sealedSteps, [event.step, sealedStep]]);
}

function expectSealedStepsKept(turns: readonly Turn[]): void {
  let sealedSteps: ReadonlyMap<number, Step> = new Map();
  for (const { before, events, after } of turns) {
    for (const event of events) sealedSteps = sealedStepsAfterEvent(sealedSteps, before, event);
    const kept = progressKeptBy(after);
    if (kept === undefined) continue;
    for (const [index, sealedStep] of sealedSteps) expect(kept.plan[index]).toStrictEqual(sealedStep);
  }
}

const newPlanAfterSeals = fc
  .record({
    first: planOfSeveralSteps,
    limits: policy,
    sealed: fc.nat(),
    plans: plansMadeAgain,
    picks: choices,
  })
  .map(({ first, limits, sealed: drawnCount, plans, picks }) => ({
    first,
    limits: PolicySchema.parse({ ...limits, replan: { times: 1 } }),
    sealedCount: 1 + (drawnCount % (first.length - 1)),
    plans,
    picks,
  }));

describe("the plan of a stream, whatever is asked of it and however often it is planned again", () => {
  it("always has the step of the stream among its steps, also where a parked or stopping stream was", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, plansMadeAgain, (steps, limits, picks, plans) => {
        for (const { after } of walk(steps, limits, picks, true, replacePlansInReports(plans))) {
          const kept = progressKeptBy(after);
          if (kept === undefined) continue;
          expect(Number.isInteger(kept.step)).toBe(true);
          expect(kept.step).toBeGreaterThanOrEqual(0);
          expect(kept.step).toBeLessThan(kept.plan.length);
        }
      }),
    );
  });

  it("never changes a sealed step before the one that a review found wrongly asked: a new plan, a park and being taken up again leave it as it was sealed", async () => {
    await fc.assert(
      fc.property(newPlanAfterSeals, (drawn) => {
        expectSealedStepsKept(liveThroughNewPlanAfterSeals(drawn));
      }),
    );
  });
});

describe("what a stream spent, whatever is asked of it", () => {
  it("never goes down from one turn to the next, also where a parked or stopping stream was", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, plansMadeAgain, (steps, limits, picks, plans) => {
        let most = 0;
        for (const { after } of walk(steps, limits, picks, true, replacePlansInReports(plans))) {
          const spent = spentKeptBy(after);
          if (spent === undefined) continue;
          expect(spent).toBeGreaterThanOrEqual(most);
          most = spent;
        }
      }),
    );
  });
});
