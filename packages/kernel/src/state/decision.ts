import type { Route } from "../plan/run.ts";
import type { Instant } from "../shared/instant.ts";
import { type Result, refuse } from "../shared/result.ts";
import { MICRO_USD_PER_USD } from "../shared/units.ts";
import type { Postponed, StreamCommand } from "./commands.ts";
import type { StreamEvent } from "./events.ts";
import { isUnheldRoundAwaited, isUnheldRoundBesideChecks, leaveUnheldRoundAlone } from "./evolution.ts";
import { movedAfter, rememberLatestHold, type Start } from "./held.ts";
import {
  type AtWork,
  type Hold,
  isAtWork,
  isInFlight,
  type StreamState,
  type StreamStatus,
} from "./state.ts";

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
 * - `another_commit`: the commit that was named is not the one that the stream keeps.
 */
export type Rejection = {
  readonly reason:
    | "already_planned"
    | "unexpected_command"
    | "stale_report"
    | "too_late"
    | "needs_authorization"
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

export function dollarsAndCents(microUsd: number): string {
  return `$${(microUsd / MICRO_USD_PER_USD).toFixed(CENT_DIGITS)}`;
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
  readonly holdOfRun?: Hold | undefined;
};

/**
 * What the event of an ask put off says of where the next ask goes, when that is not the route
 * that refused it: the other route of its role, or back to its own. See `movedAfter`. `whileHeld`
 * is the route that the role names to use while its own is held.
 */
export function movedBy(asking: Asked, whileHeld: Route | undefined, refused: Hold): { movesTo?: Start } {
  const { asked, standsInFor, otherHolds, holdOfRun } = asking;
  const known = rememberLatestHold(rememberLatestHold(otherHolds, holdOfRun), refused);
  const movesTo = movedAfter(asked, standsInFor, whileHeld, known);
  return movesTo === undefined ? {} : { movesTo };
}

export function roundAnsweredBy(state: StreamState, ask: number): StreamState | undefined {
  if (!isInFlight(state) || !("ask" in state)) return undefined;
  if (state.ask === ask) return state;
  const isOfUnheldRound =
    isUnheldRoundBesideChecks(state) && isUnheldRoundAwaited(state) && state.unheld.ask === ask;
  return isOfUnheldRound ? leaveUnheldRoundAlone(state) : undefined;
}

export function holdWaitedOutBy(state: AtWork): Hold | undefined {
  const workThatMayCarryAHold: { readonly status: StreamStatus; readonly hold?: Hold | undefined } = state;
  return workThatMayCarryAHold.hold;
}

export function isToldToGivePlace(state: AtWork): boolean {
  return state.status === "running" ? state.isToldToGivePlace : state.givingPlace === "told";
}

export function isWaitingForLastWord(state: StreamState): boolean {
  return state.status === "stopping" || (isAtWork(state) && isToldToGivePlace(state));
}

export function hasSessionThatMayGivePlace(state: StreamState, now?: Instant): state is AtWork {
  if (!isAtWork(state)) return false;
  const hold = holdWaitedOutBy(state);
  return hold === undefined || (now !== undefined && hold.until <= now);
}
