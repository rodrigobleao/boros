import { type Policy, streamBudgetMicroUsd } from "../policy/policy.ts";
import { type Result, refuse } from "../shared/result.ts";
import { MICRO_USD_PER_USD } from "../shared/units.ts";
import type { StreamCommand } from "./commands.ts";
import type { StreamEvent } from "./events.ts";
import type { StreamState, StreamStatus } from "./state.ts";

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
