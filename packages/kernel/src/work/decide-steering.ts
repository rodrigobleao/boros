import { type Policy, streamBudgetMicroUsd } from "../policy/policy.ts";
import { accept } from "../shared/result.ts";
import { type CommandOf, type Decision, reject } from "./decision.ts";
import { resumed, spentBy, startsASession } from "./resume.ts";
import { isUnfinished, type StreamState } from "./state.ts";

/**
 * The rules of what whoever answers for the work may tell a stream: stop, go on, and enter the
 * trunk. None of these is ever waited for. A stream that stops says so and asks nobody.
 */

const CANCELLED = "The stream was cancelled.";

/**
 * A stream with work ahead of it stops where it is. One that is entering the trunk does not: the
 * trunk may have taken it already, and a stream that is in the trunk was not cancelled.
 */
export function onCancel(state: StreamState, command: CommandOf<"CancelStream">): Decision {
  if (state.status === "integrating") return reject(state, "too_late");
  if (!isUnfinished(state)) return reject(state, "unexpected_command");
  return accept([{ type: "StreamParked", reason: "cancelled", detail: command.why ?? CANCELLED }]);
}

/**
 * A parked stream goes on from where it stopped. Not one that waits for an authorization, which
 * this is not. And not one that would start a session with nothing left to spend: the budget is
 * raised in the policy first.
 */
export function onResume(state: StreamState, policy: Policy): Decision {
  if (state.status !== "parked") return reject(state, "unexpected_command");
  if (state.reason === "needs_authorization") return reject(state, "needs_authorization");
  const next = resumed(state);
  if (startsASession(next) && spentBy(next) >= streamBudgetMicroUsd(policy)) {
    return reject(state, "budget_exhausted");
  }
  return accept([{ type: "StreamResumed" }]);
}

/**
 * The commit that waits for an authorization may enter the trunk. When the command names a commit,
 * it has to be that one: nobody lets in a change other than the one they looked at.
 */
export function onAuthorize(state: StreamState, command: CommandOf<"AuthorizeStream">): Decision {
  if (state.status !== "parked" || state.reason !== "needs_authorization" || !("head" in state.at)) {
    return reject(state, "unexpected_command");
  }
  const { head } = state.at;
  if (command.head !== undefined && command.head !== head) return reject(state, "another_commit");
  return accept([{ type: "StreamAuthorized", head }]);
}
