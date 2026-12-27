import { streamBudgetMicroUsd } from "../policy/policy.ts";
import type { Held } from "../policy/request.ts";
import { accept } from "../shared/result.ts";
import type { Report } from "./commands.ts";
import { type CommandOf, type Decision, reject, type StateIn } from "./decision.ts";
import type { StreamEvent } from "./events.ts";
import { REASONS_THAT_SAY_WHERE_CAUSE_LIES } from "./ladder.ts";
import type { NewVersion } from "./part-of-boros.ts";
import { repairedOnTop, resumed, spentBy, startsASession } from "./resume.ts";
import {
  canWaitOnNamedStreams,
  holdWaitedOutBy,
  isAtWork,
  isUnfinished,
  needsAuthorization,
  type StreamState,
} from "./state.ts";

/**
 * The rules of what whoever answers for the work may tell a stream: stop, go on, and enter the
 * trunk. None of these is ever waited for. A stream that stops says so and asks nobody.
 */

const CANCELLED = "The stream was cancelled.";

export function onCancel(state: StreamState, command: CommandOf<"CancelStream">): Decision {
  if (state.status === "integrating") return reject(state, "too_late");
  if (state.status === "parked" && state.reason === "cancelled") return accept([]);
  const parkable = isUnfinished(state) || state.status === "parked";
  if (!parkable || state.status === "stopping") return reject(state, "unexpected_command");
  const why = command.why ?? CANCELLED;
  if (isAtWork(state) && holdWaitedOutBy(state) === undefined)
    return accept([{ type: "StreamStopping", why }]);
  return accept([{ type: "StreamParked", reason: "cancelled", detail: why }]);
}

/** The report that each kind of work ends with. */
const LAST_WORD = {
  planning: "ReportPlan",
  running: "ReportRun",
  diagnosing: "ReportDiagnosis",
  replanning: "ReportPlan",
  reviewing: "ReportReview",
} as const;

/**
 * The last word of work that was told to stop. Whatever it says of the work, the stream is parked:
 * nobody waits for the result any more. What the work consumed counts like any other, and the
 * session it left can be picked up if the stream is taken up again. Work that could not even say
 * so parks the stream all the same.
 */
export function onLastWord(state: StateIn<"stopping">, command: Report): Decision {
  const parked: StreamEvent = { type: "StreamParked", reason: "cancelled", detail: state.why };
  if (command.type === "ReportEffectFailure") return accept([parked]);
  if (command.type !== LAST_WORD[state.at.status] || !("usage" in command)) {
    return reject(state, "stale_report");
  }
  if (command.outcome.kind === "setup_could_not_run") return accept([parked]);
  const session = "session" in command ? command.session : undefined;
  const stopped: StreamEvent = {
    type: "WorkStopped",
    usage: command.usage,
    ...(session === undefined ? {} : { session }),
  };
  return accept([stopped, parked]);
}

function newVersionThatMayTakeUp(
  { reason, causeLiesIn, borosCommit: stoppedUnder }: StateIn<"parked">,
  { startConditions }: Held,
): NewVersion | undefined {
  const borosCommit = startConditions?.borosCommit;
  if (!REASONS_THAT_SAY_WHERE_CAUSE_LIES.has(reason) || causeLiesIn?.kind !== "boros") return undefined;
  if (borosCommit === undefined || stoppedUnder === undefined || borosCommit === stoppedUnder)
    return undefined;
  return { borosCommit, part: causeLiesIn.part };
}

/**
 * A parked stream goes on from where it stopped. Not one whose change is above what its request
 * lets into the trunk: going on would let it in, and only an authorization does that. And not one
 * that would start a session with nothing left to spend: the budget is raised in the policy first.
 */
export function onResume(state: StreamState, command: CommandOf<"ResumeStream">, policy: Held): Decision {
  if (state.status !== "parked") return reject(state, "unexpected_command");
  if (needsAuthorization(state)) return reject(state, "needs_authorization");
  const newVersion = command.newVersionRuns ? newVersionThatMayTakeUp(state, policy) : undefined;
  if (command.newVersionRuns && newVersion === undefined) return reject(state, "unexpected_command");
  const repair = repairedOnTop(state);
  const next = resumed(state, repair);
  if (startsASession(next) && spentBy(next) >= streamBudgetMicroUsd(policy)) {
    return reject(state, "budget_exhausted");
  }
  return accept([
    {
      type: "StreamResumed",
      ...(repair ? { repair } : {}),
      ...(newVersion === undefined ? {} : { newVersion }),
    },
  ]);
}

/**
 * The commit of a stream that ended above what its request lets in may enter the trunk, once
 * whoever answers for the work says so. When the command names a commit, it has to be that one:
 * nobody lets in a change other than the one they looked at. A beginning of its id is enough: it is
 * compared with that one commit only, and the event names the whole id. The event also says what was
 * let in, its tier and what of its judges it touches, so that a repair of it can be compared with it.
 */
export function onAuthorize(state: StreamState, command: CommandOf<"AuthorizeStream">): Decision {
  if (state.status !== "parked" || state.reason !== "needs_authorization" || !("head" in state.at)) {
    return reject(state, "unexpected_command");
  }
  const { head, assessed } = state.at;
  if (command.head !== undefined && !head.startsWith(command.head)) return reject(state, "another_commit");
  const judges = assessed?.judges;
  const letIn = assessed ? { tier: assessed.tier, ...(judges ? { judges } : {}) } : {};
  return accept([{ type: "StreamAuthorized", head, ...letIn }]);
}

export function onReplaceAfter(state: StreamState, command: CommandOf<"ReplaceAfter">): Decision {
  if (!canWaitOnNamedStreams(state)) return reject(state, "unexpected_command");
  const { replaced, replacement } = command;
  return accept([{ type: "AfterReplaced", replaced, replacement }]);
}
