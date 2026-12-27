import { z } from "zod";
import type { EventOf } from "./evolution.ts";
import { GateNameSchema, type Plan, StepIndexSchema, TitleSchema } from "./plan.ts";
import { FindingSchema } from "./run.ts";

export const MovedSchema = z.object({
  steps: z.array(z.object({ step: StepIndexSchema, title: TitleSchema })).readonly(),
  findings: z.array(FindingSchema.pick({ path: true, problem: true })).readonly(),
  checks: z.array(GateNameSchema).readonly(),
});
export type Moved = z.infer<typeof MovedSchema>;

type FindingToldByPath = Moved["findings"][number];
type ReviewEnded = EventOf<"ReviewPassed" | "ReviewRejected" | "ReviewFailed" | "ReviewPostponed">;

export type PartOfRound = "gates" | "checks";
type RefusalThatCounted = { readonly gate: string; readonly awaits: PartOfRound };

export type Movement = {
  readonly moved: Moved;
  readonly openFindings: readonly FindingToldByPath[];
  readonly refusals: readonly RefusalThatCounted[];
};

const NOTHING: Moved = { steps: [], findings: [], checks: [] };

export const MOVEMENT_OF_NEW_PLAN: Movement = { moved: NOTHING, openFindings: [], refusals: [] };

export function hasAnythingMoved({ steps, findings, checks }: Moved): boolean {
  return steps.length + findings.length + checks.length > 0;
}

export function startMovementOver(movement: Movement): Movement {
  return { ...movement, moved: NOTHING };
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
  return { ...movement, moved: { ...movement.moved, steps: [...movement.moved.steps, ...sealed] } };
}

function movementOnceReviewFound(movement: Movement, found: readonly FindingToldByPath[]): Movement {
  const namedPaths = new Set(found.map(({ path }) => path));
  const known = [...movement.moved.findings, ...movement.openFindings];
  return {
    ...movement,
    moved: { ...movement.moved, findings: known.filter(({ path }) => !namedPaths.has(path)) },
    openFindings: found.map(({ path, problem }) => ({ path, problem })),
  };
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
  const { moved, refusals } = movement;
  return {
    ...movement,
    moved: { ...moved, checks: moved.checks.filter((gate) => gate !== refusal.gate) },
    refusals: [...refusals.filter(({ gate }) => gate !== refusal.gate), refusal],
  };
}

function movementOncePassed(
  movement: Movement,
  hasPassed: (refusal: RefusalThatCounted) => boolean,
): Movement {
  const { moved, refusals } = movement;
  const passed = refusals.filter(hasPassed).map(({ gate }) => gate);
  return {
    ...movement,
    moved: { ...moved, checks: [...moved.checks, ...passed] },
    refusals: refusals.filter((refusal) => !hasPassed(refusal)),
  };
}

export function movementAfterGatesOfMachine(movement: Movement): Movement {
  return movementOncePassed(movement, ({ awaits }) => awaits !== "checks");
}

export function movementAfterWholeRoundPassed(movement: Movement): Movement {
  return movementOncePassed(movement, () => true);
}

export function movementAfterRoundPassed(movement: Movement, lastPart: PartOfRound): Movement {
  return lastPart === "gates"
    ? movementAfterGatesOfMachine(movement)
    : movementAfterWholeRoundPassed(movement);
}
