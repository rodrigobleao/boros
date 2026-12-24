import { type Policy, streamBudgetMicroUsd } from "../policy/policy.ts";
import { type Result, refuse } from "../shared/result.ts";
import { MICRO_USD_PER_USD } from "../shared/units.ts";
import type { Postponed, StreamCommand } from "./commands.ts";
import type { StreamEvent } from "./events.ts";
import { movedAfter, rememberLatestHold, type Start } from "./held.ts";
import type { Route } from "./run.ts";
import type { Hold, StreamState, StreamStatus } from "./state.ts";

/** What the rules of a stream share, whatever the part of its life they decide about. */

/**
 * Why a command was refused.
 * - `already_planned`: the stream exists.
 * - `unexpected_command`: the stream is not waiting for this.
 * - `stale_report`: a report about something the stream already moved past, such as a second
 *   delivery of the same result. Refusing it is what makes a repeated report harmless.
 * - `too_late`: the stream is entering the trunk, and may already be there.
 * - `needs_authorization`: the change of the stream is above what its request lets into the trunk,
 *   and taking the stream up again does not let it in.
 * - `budget_exhausted`: the stream spent what it may, and going on would spend more.
 * - `another_commit`: the commit that was named is not the one that the stream keeps.
 */
export type Rejection = {
  readonly reason:
    | "already_planned"
    | "unexpected_command"
    | "stale_report"
    | "too_late"
    | "needs_authorization"
    | "budget_exhausted"
    | "another_commit";
  readonly status: StreamStatus;
};

export type Decision = Result<StreamEvent[], Rejection>;
export type CommandOf<Type extends StreamCommand["type"]> = Extract<StreamCommand, { type: Type }>;
export type StateIn<Status extends StreamStatus> = Extract<StreamState, { status: Status }>;

/** Money is shown to people in dollars and cents. */
const CENT_DIGITS = 2;

export function reject(state: StreamState, reason: Rejection["reason"]): Decision {
  return refuse({ reason, status: state.status });
}

function dollars(microUsd: number): string {
  return `$${(microUsd / MICRO_USD_PER_USD).toFixed(CENT_DIGITS)}`;
}

/** No run starts once the stream spent what it may. What it proved stays on its branch. */
export function parkedForBudget(spentMicroUsd: number, policy: Policy): StreamEvent[] {
  const budget = streamBudgetMicroUsd(policy);
  if (spentMicroUsd < budget) return [];
  const detail = `The stream spent ${dollars(spentMicroUsd)} of the ${dollars(budget)} it may spend.`;
  return [{ type: "StreamParked", reason: "budget_exhausted", detail }];
}

/**
 * What the event of work put off says of who could not take it. The model goes in only when it is
 * the model of the route that was asked. A refusal that names another one says nothing sure of the
 * route that was asked, so the whole runtime waits, as it does for a refusal that names none.
 */
export function holdOfPostponedRoute(route: Route, outcome: Postponed): Hold {
  const { until, why, model } = outcome;
  const ofTheRoute = model !== undefined && model === route.model;
  return { runtime: route.runtime, ...(ofTheRoute ? { model } : {}), until, why };
}

/**
 * Who a rung or a review asked, the route that one stood in for, and the holds that the stream
 * keeps aside. The hold that the ask waited for is not needed: it is of the route that was refused
 * again, and the refusal ends later.
 */
type Asked = {
  readonly asked: Route;
  readonly standsInFor: Route | undefined;
  readonly otherHolds: readonly Hold[];
};

/**
 * What the event of an ask put off says of where the next ask goes, when that is not the route
 * that refused it: the other route of its role, or back to its own. See `movedAfter`. `whileHeld`
 * is the route that the role names to use while its own is held.
 */
export function movedBy(asking: Asked, whileHeld: Route | undefined, refused: Hold): { movesTo?: Start } {
  const { asked, standsInFor, otherHolds } = asking;
  const known = rememberLatestHold(otherHolds, refused);
  const movesTo = movedAfter(asked, standsInFor, whileHeld, known);
  return movesTo === undefined ? {} : { movesTo };
}
