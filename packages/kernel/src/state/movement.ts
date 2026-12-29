import { z } from "zod";
import { GateNameSchema, type Plan, StepIndexSchema, TitleSchema } from "../plan/plan.ts";
import { FindingSchema } from "../plan/run.ts";
import type { EventOf } from "./evolution.ts";
import { isRefusalOfOtherLines, isSameRefusal, type Refusal, RefusalOfOtherLinesSchema } from "./refusal.ts";

export const MovedSchema = z.object({
  steps: z.array(z.object({ step: StepIndexSchema, title: TitleSchema })).readonly(),
  findings: z.array(FindingSchema.pick({ path: true, problem: true })).readonly(),
  checks: z.array(GateNameSchema).readonly(),
});
export type Moved = z.infer<typeof MovedSchema>;

export const MovedSinceAnyAnalystSchema = MovedSchema.extend({
  refusals: z.array(RefusalOfOtherLinesSchema).readonly(),
});
type MovedSinceAnyAnalyst = z.infer<typeof MovedSinceAnyAnalystSchema>;

type FindingToldByPath = Moved["findings"][number];
type ReviewEnded = EventOf<"ReviewPassed" | "ReviewRejected" | "ReviewFailed" | "ReviewPostponed">;

export type PartOfRound = "gates" | "checks";
export type PassThatSettlesRefusal = PartOfRound | "entry";
type RefusalThatCounted = { readonly gate: string; readonly awaits: PassThatSettlesRefusal };

export type Movement = {
  readonly moved: Moved;
  readonly movedSinceAnyAnalyst: MovedSinceAnyAnalyst;
  readonly openFindings: readonly FindingToldByPath[];
  readonly refusals: readonly RefusalThatCounted[];
  readonly refusalsOfStep: readonly Refusal[];
  readonly letGoOnAfter?: Refusal | undefined;
};

const NOTHING: Moved = { steps: [], findings: [], checks: [] };

const NOTHING_SINCE_ANY_ANALYST: MovedSinceAnyAnalyst = { ...NOTHING, refusals: [] };

export const MOVEMENT_OF_NEW_PLAN: Movement = {
  moved: NOTHING,
  movedSinceAnyAnalyst: NOTHING_SINCE_ANY_ANALYST,
  openFindings: [],
  refusals: [],
  refusalsOfStep: [],
};

export function hasAnythingMoved({ steps, findings, checks }: Moved): boolean {
  return steps.length + findings.length + checks.length > 0;
}

export function startMovementOver(movement: Movement): Movement {
  return { ...movement, moved: NOTHING, movedSinceAnyAnalyst: NOTHING_SINCE_ANY_ANALYST };
}

export function hasAnythingMovedSinceAnyAnalyst({ movedSinceAnyAnalyst }: Movement): boolean {
  return hasAnythingMoved(movedSinceAnyAnalyst) || movedSinceAnyAnalyst.refusals.length > 0;
}

export function wasLetGoOnAfter({ letGoOnAfter }: Movement, refusal: Refusal): boolean {
  return letGoOnAfter !== undefined && isSameRefusal(letGoOnAfter, refusal);
}

export function startMovementOverAtLadderEnd(movement: Movement, letGoOnAfter?: Refusal): Movement {
  return { ...movement, movedSinceAnyAnalyst: NOTHING_SINCE_ANY_ANALYST, letGoOnAfter };
}

function changeBothAccounts(movement: Movement, change: (account: Moved) => Partial<Moved>): Movement {
  const { moved, movedSinceAnyAnalyst } = movement;
  return {
    ...movement,
    moved: { ...moved, ...change(moved) },
    movedSinceAnyAnalyst: { ...movedSinceAnyAnalyst, ...change(movedSinceAnyAnalyst) },
  };
}

type StepBeingSealed = {
  readonly movement: Movement;
  readonly plan: Plan;
  readonly step: number;
  readonly allSealed: boolean;
};

export function movementAfterSeal({ movement, plan, step, allSealed }: StepBeingSealed): Movement {
  if (allSealed) return movement;
  const sealed = plan.slice(step, step + 1).map(({ title }) => ({ step, title }));
  return changeBothAccounts(movement, ({ steps }) => ({ steps: [...steps, ...sealed] }));
}

function movementOnceReviewFound(movement: Movement, found: readonly FindingToldByPath[]): Movement {
  const namedPaths = new Set(found.map(({ path }) => path));
  const withClosed = changeBothAccounts(movement, ({ findings }) => ({
    findings: [...findings, ...movement.openFindings].filter(({ path }) => !namedPaths.has(path)),
  }));
  return { ...withClosed, openFindings: found.map(({ path, problem }) => ({ path, problem })) };
}

export function movementAfterReview(movement: Movement, event: ReviewEnded): Movement {
  switch (event.type) {
    case "ReviewPassed":
      return movementOnceReviewFound(movement, []);
    case "ReviewRejected":
      return movementOnceReviewFound(movement, event.findings);
    case "ReviewFailed":
    case "ReviewPostponed":
      return movement;
  }
}

export function movementAfterRefusal(movement: Movement, refusal: RefusalThatCounted): Movement {
  const withoutGate = changeBothAccounts(movement, ({ checks }) => ({
    checks: checks.filter((gate) => gate !== refusal.gate),
  }));
  const ofOtherGates = movement.refusals.filter(({ gate }) => gate !== refusal.gate);
  const ofEntry = movement.refusals.find(({ gate, awaits }) => gate === refusal.gate && awaits === "entry");
  return { ...withoutGate, refusals: [...ofOtherGates, ofEntry ?? refusal] };
}

function movementOncePassed(
  movement: Movement,
  hasPassed: (refusal: RefusalThatCounted) => boolean,
): Movement {
  const { refusals } = movement;
  const passed = refusals.filter(hasPassed).map(({ gate }) => gate);
  const withPassed = changeBothAccounts(movement, ({ checks }) => ({ checks: [...checks, ...passed] }));
  return { ...withPassed, refusals: refusals.filter((refusal) => !hasPassed(refusal)) };
}

export function movementAfterGatesOfMachine(movement: Movement): Movement {
  return movementOncePassed(movement, ({ awaits }) => awaits === "gates");
}

export function movementAfterWholeRoundPassed(movement: Movement): Movement {
  return movementOncePassed(movement, ({ awaits }) => awaits === "checks");
}

export function movementAfterEntryRoundPassed(movement: Movement): Movement {
  return movementOncePassed(movement, ({ awaits }) => awaits === "entry");
}

export function movementAfterRoundPassed(movement: Movement, lastPart: PartOfRound): Movement {
  return lastPart === "gates"
    ? movementAfterGatesOfMachine(movement)
    : movementAfterWholeRoundPassed(movement);
}

export function rememberRefusalOfStep(movement: Movement, refusal: Refusal): Movement {
  const { movedSinceAnyAnalyst, refusalsOfStep } = movement;
  const hasMoved = isRefusalOfOtherLines(refusal, refusalsOfStep);
  return {
    ...movement,
    movedSinceAnyAnalyst: hasMoved
      ? { ...movedSinceAnyAnalyst, refusals: [...movedSinceAnyAnalyst.refusals, refusal] }
      : movedSinceAnyAnalyst,
    refusalsOfStep: [...refusalsOfStep, refusal],
  };
}

export function forgetRefusalsOfStep(movement: Movement): Movement {
  return { ...movement, refusalsOfStep: [] };
}
