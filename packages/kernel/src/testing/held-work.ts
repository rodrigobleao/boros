import type { Plan } from "../plan/plan.ts";
import { type Policy, PolicySchema } from "../policy/policy.ts";
import type { Instant } from "../shared/instant.ts";
import { isAtWork, type StreamState } from "../state/state.ts";
import { policy } from "./arbitraries.ts";
import { answers, apply, walk } from "./walk.ts";

export const policyThatClimbsAtOnceToANewPlan = policy.map((limits) =>
  PolicySchema.parse({
    ...limits,
    maxAttemptsPerStep: 1,
    routes: { ...limits.routes, rescue: undefined, compete: [] },
  }),
);

export type WorkWaitingOutAHold = { readonly state: StreamState; readonly holdEndsAt: Instant };

function holdEndOfWorkAt(state: StreamState): Instant | undefined {
  return isAtWork(state) && "hold" in state ? state.hold?.until : undefined;
}

export function heldWorkThatWalksReach(
  plan: Plan,
  limits: Policy,
  choices: readonly number[],
): WorkWaitingOutAHold[] {
  return walk(plan, limits, choices, false)
    .flatMap(({ after }, nextTurn) => [
      after,
      ...answers(after, nextTurn, plan).map((answer) => apply(after, answer, limits).after),
    ])
    .flatMap((state) => {
      const holdEndsAt = holdEndOfWorkAt(state);
      return holdEndsAt === undefined ? [] : [{ state, holdEndsAt }];
    });
}
