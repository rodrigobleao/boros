import type { Plan } from "../plan/plan.ts";
import type { Route } from "../plan/run.ts";
import type { Policy } from "../policy/policy.ts";
import { carryingEveryPlanWhole } from "./arbitraries.ts";
import { effectsOfTurn } from "./telling.ts";
import { type Turn, walk } from "./walk.ts";

const TURNS_ENOUGH_TO_SEAL_ANY_PLAN = 500;

export function turnsUntilAllSealed(steps: Plan, limits: Policy): Turn[] {
  const turns = walk(
    steps,
    carryingEveryPlanWhole(limits),
    Array(TURNS_ENOUGH_TO_SEAL_ANY_PLAN).fill(0),
    false,
  );
  return turns.slice(0, turns.findIndex(({ after }) => after.status === "assessing") + 1);
}

export type RunSeen = {
  readonly route: Route;
  readonly rescued: boolean;
  readonly picksUpSession: boolean;
  readonly sessionLeftBy: Route | undefined;
};

export function runsSeenIn(turns: readonly Turn[]): RunSeen[] {
  let sessionLeftBy: Route | undefined;
  return turns.flatMap((turn) => {
    const { before, events, after } = turn;
    const leavesSession = events.some((event) => "session" in event && event.session !== undefined);
    if (before.status === "running" && leavesSession) sessionLeftBy = before.route;
    return effectsOfTurn(turn).flatMap((effect) => {
      if (effect.kind !== "ExecuteRun") return [];
      const picksUpSession = effect.continues?.session !== undefined;
      const rescued = "rescued" in after && after.rescued;
      return [{ route: effect.route, rescued, picksUpSession, sessionLeftBy }];
    });
  });
}

export function runtimeAndModelOf(route: Route | undefined): string {
  return `${route?.runtime} ${route?.model}`;
}
