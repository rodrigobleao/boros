import { partNamedByReportOrBefore } from "../plan/part-of-boros.ts";
import { MAX_SUMMARY_CHARS } from "../plan/plan.ts";
import { assess, filesOf, isAtLeast, type Judges, MAX_NAMED_JUDGES, type Tier } from "../plan/risk.ts";
import type { Policy } from "../policy/policy.ts";
import type { Held } from "../policy/request.ts";
import { reviewerOf, reviewRoutingOf } from "../policy/routing.ts";
import { takeNextRung } from "../retry/ladder.ts";
import { accept } from "../shared/result.ts";
import {
  type CommandOf,
  type Decision,
  holdOfPostponedRoute,
  movedBy,
  reject,
  type StateIn,
} from "../state/decision.ts";
import type { StreamEvent } from "../state/events.ts";
import { copyHowStreamEntered } from "../state/events-trunk.ts";
import {
  copyWhyJoiningWasRefused,
  isJoiningBeingRead,
  isJoiningJudgedByGates,
  isOwedRoundAwaited,
  numberRoundOfReview,
} from "../state/evolution.ts";
import { putOffOrParkInvalidRequest } from "../state/invalid-request.ts";
import type { Assessed, LetIn } from "../state/progress.ts";
import type { StreamState } from "../state/state.ts";
import { askReviewOfJoinedPlaces, goOnAfterJoinedPlacesPassed, undoJoining } from "./decide-joined-clash.ts";
import { sayHowMendOfRefusalGoes } from "./decide-mend.ts";
import {
  askedAgain,
  copyTrunkUnderWhenNamed,
  copyUnnoticedChangesWhenTold,
  gatesPassedAsReported,
  parkWhenGateCouldNotRun,
  parkWhenOutsideCauseStands,
} from "./decide-step.ts";

/** The rules of the change of a stream, from its last commit to the trunk. */

/** What stands where the rest of a text was, when not all of it fits. */
const CUT_MARK = "...";

/**
 * A file named in the words of a stream that parks is cut to this, so that the words of what is new
 * since an authorization leave room for what set the tier, within what an event holds.
 */
export const MAX_NAMED_PATH_CHARS = 120;

/** The text, or as much of its beginning as fits in `chars` with the mark of the cut. */
function cutTextToCharsWithMark(text: string, chars: number): string {
  return text.length > chars ? `${text.slice(0, chars - CUT_MARK.length)}${CUT_MARK}` : text;
}

/** The first file of its judges that a change touches and that the change that was let in did not. */
function newJudge(judges: Judges | undefined, letIn: LetIn): string | undefined {
  const touched = new Set([...(letIn.judges?.checks ?? []), ...(letIn.judges?.tests ?? [])]);
  return [...(judges?.checks ?? []), ...(judges?.tests ?? [])].find((path) => !touched.has(path));
}

export function isListOfJudgesFull(named: readonly string[]): boolean {
  return named.length >= MAX_NAMED_JUDGES;
}

/**
 * Whether a list of judges is as long as a list may be: it may have left names out, so the change may
 * touch a file of its judges that it does not name.
 */
function isFull(judges: Judges | undefined): boolean {
  return isListOfJudgesFull(judges?.checks ?? []) || isListOfJudgesFull(judges?.tests ?? []);
}

/**
 * What is new in a change since whoever answers for the work let it in, in words that begin with a
 * space: a higher tier, and a file of its judges that the change that was let in did not touch, or,
 * when every file it names was touched and it names as many as it may, that it may touch another.
 * Nothing when nothing was let in, or when nothing of that is new.
 */
function newSince(letIn: LetIn | undefined, { tier, judges }: Assessed): string {
  if (!letIn) return "";
  const higher = isAtLeast(letIn.tier, tier)
    ? ""
    : ` It is ${tier} now, and was ${letIn.tier} when it was let in.`;
  const judge = newJudge(judges, letIn);
  if (judge !== undefined) {
    return `${higher} It touches ${cutTextToCharsWithMark(judge, MAX_NAMED_PATH_CHARS)}, which judges it, and the change that was let in did not.`;
  }
  const unnamed = isFull(judges)
    ? ` It touches more files of its judges than can be named, so it may touch one that the change that was let in did not.`
    : "";
  return `${higher}${unnamed}`;
}

/**
 * Whether the word of whoever answers for the work still holds for a change: it is not above the
 * tier that was let in, and every file of its judges was touched by the change that was let in. A
 * list of judges that is full may have left names out, so it may touch something new.
 */
function stillHolds(letIn: LetIn, { tier, judges }: Assessed): boolean {
  return isAtLeast(letIn.tier, tier) && !isFull(judges) && newJudge(judges, letIn) === undefined;
}

/**
 * What follows the approval of a change. A change above what its request lets in parks, unless it
 * is the repair of a change that was let in, for a trunk that took other work first, and the word
 * of the owner still holds for it: it then goes on to the trunk as a change that was let in, and
 * the log says under which word. Nobody is asked the same thing a second time.
 */
function afterApproval(state: StateIn<"reviewing">, policy: Held): StreamEvent[] {
  const { letIn } = state;
  const above = !isAtLeast(policy.risk.autonomy, state.tier);
  if (above && letIn && stillHolds(letIn, state)) {
    return [{ type: "AuthorizationHeld", head: state.head, from: letIn.head }];
  }
  return endedAbove(state.tier, state.because, newSince(letIn, state), policy);
}

/**
 * A change above what its request lets into the trunk by itself ends its stream: the stream is
 * parked, the work is kept on its branch, and nothing waits for it. What may enter was said when
 * the work was asked, by the request or else by the policy, so nobody is asked now. Whoever answers
 * for the work may still let that commit in afterwards. The reason keeps the name it has in the
 * logs that exist. What set the tier is cut when it would make the detail longer than an event holds.
 * Work that boros asked of itself has nobody to ask for it again, so it is told the one way in.
 * `news` says what is new since an earlier word of the owner, when the change was let in before.
 */
function endedAbove(tier: Tier, because: string, news: string, policy: Held): StreamEvent[] {
  const { autonomy } = policy.risk;
  if (isAtLeast(autonomy, tier)) return [];
  const way = policy.own
    ? "Let this one in"
    : `Ask again with \`autonomy\` ${tier} to let it in, or let this one in`;
  const said = (why: string) =>
    `The change is ${tier}, above the ${autonomy} that this request lets into the trunk by itself. ${why}${news} ${way} with \`boros authorize\`.`;
  const why = cutTextToCharsWithMark(because, MAX_SUMMARY_CHARS - said("").length);
  return [{ type: "StreamParked", reason: "needs_authorization", detail: said(why) }];
}

/**
 * What the stream changed decides what happens to it. A tier that the policy wants reviewed goes to
 * a reviewer first, whatever else becomes of it: whoever lets a change in afterwards is shown one
 * that was read. A tier that needs no review goes to the trunk, or ends above what its request lets in.
 * A change that changes no file is always reviewed, whatever its tier and whatever the policy says:
 * it claims that the trunk already does what was asked, and an agent that says so wrongly would
 * otherwise reach the trunk as done without anyone reading it.
 * A change that was let in and then repaired for a trunk that took other work first is always
 * reviewed too, whatever its tier and whatever the policy says: it is no longer the change that was
 * let in, and nobody read it yet.
 */
export function onChangeReport(
  state: StreamState,
  command: CommandOf<"ReportChange">,
  policy: Held,
): Decision {
  if (state.status !== "assessing") return reject(state, "stale_report");
  const { tier, because, judges } = assess(command.change, policy.risk);
  const files = filesOf(command.change);
  const needsReview = files === 0 || state.letIn !== undefined || isAtLeast(tier, policy.review.fromTier);
  const assessed: StreamEvent = {
    type: "ChangeAssessed",
    head: state.head,
    tier,
    because,
    files,
    lines: command.change.lines,
    ...(needsReview ? { reviewer: reviewerOf(policy), ...policy.startConditions } : {}),
    ...(judges ? { judges } : {}),
  };
  // A change that goes on unread holds nothing that was let in, which would have sent it to a
  // review, so nothing is new since a word of the owner.
  return accept([assessed, ...(needsReview ? [] : endedAbove(tier, because, "", policy))]);
}

/**
 * A review that ended without a verdict says nothing about the change, so it is asked again, as
 * many times as a step is attempted. After that the stream is parked: a change that could not be
 * reviewed does not enter the trunk as if it had been.
 */
function afterNoVerdict(state: StateIn<"reviewing">, policy: Policy, why: string): StreamEvent[] {
  if (state.failures + 1 < policy.maxAttemptsPerStep) return [];
  if (isJoiningBeingRead(state)) return [undoJoining(state, { kind: "no_verdict", why })];
  const detail = `The review ended ${state.failures + 1} times without a verdict.`;
  return [{ type: "StreamParked", reason: "review_failed", detail }];
}

function copyChangeReadWhenNamed({ changeRead }: Pick<CommandOf<"ReportReview">, "changeRead">) {
  return changeRead === undefined ? {} : { changeRead };
}

export function onReviewReport(
  state: StreamState,
  command: CommandOf<"ReportReview">,
  policy: Held,
): Decision {
  if (state.status !== "reviewing") return reject(state, "stale_report");
  const { usage, outcome } = command;
  const round = numberRoundOfReview(state);
  const ended = { ...copyChangeReadWhenNamed(command), usage };
  switch (outcome.kind) {
    case "approved": {
      const goesOn = isJoiningBeingRead(state)
        ? goOnAfterJoinedPlacesPassed(state)
        : afterApproval(state, policy);
      return accept([{ type: "ReviewPassed", round, ...ended }, ...goesOn]);
    }
    case "rejected": {
      const { findings } = outcome;
      const rejected: StreamEvent = { type: "ReviewRejected", round, findings, ...ended };
      if (isJoiningBeingRead(state)) {
        return accept([rejected, undoJoining(state, { kind: "review", findings })]);
      }
      const partOfBoros = partNamedByReportOrBefore(findings, state.partOfBoros);
      return accept([
        rejected,
        ...takeNextRung({ ...state, partOfBoros }, policy, { kind: "review_rejected", findings }),
      ]);
    }
    case "failed":
      return accept([
        { type: "ReviewFailed", round, why: outcome.why, ...ended },
        ...afterNoVerdict(state, policy, outcome.why),
      ]);
    case "postponed": {
      const held = holdOfPostponedRoute(state.reviewer, outcome);
      const moved = movedBy({ asked: state.reviewer, ...state }, reviewRoutingOf(policy).whileHeld, held);
      return accept([{ type: "ReviewPostponed", round, ...held, ...moved, usage }]);
    }
    case "invalid_request":
      return accept(putOffOrParkInvalidRequest(state, outcome.why, { usage }));
  }
}

const ROUND_OF_COMMITTED_CHANGE = {
  checking: { purpose: "change", refusedAs: "change_refused" },
  reverifying: { purpose: "integration", refusedAs: "broken_after_rebase" },
  proving: { purpose: "entry", refusedAs: "change_refused" },
} as const;

export function onGatesOfCommittedChange(
  state: StateIn<"checking" | "reverifying" | "proving">,
  { outcome }: CommandOf<"ReportGates">,
  policy: Held,
): Decision {
  const { purpose, refusedAs } = ROUND_OF_COMMITTED_CHANGE[state.status];
  if (outcome.kind === "passed") {
    const reviewAsked = isJoiningJudgedByGates(state) ? [askReviewOfJoinedPlaces("trunk", policy)] : [];
    return accept([gatesPassedAsReported(purpose, outcome), ...reviewAsked]);
  }
  if (outcome.kind === "could_not_run") return accept(parkWhenGateCouldNotRun(purpose, outcome));
  const { gate, detail, writtenBySteps } = outcome;
  const refused = { gate, detail, ...(writtenBySteps === undefined ? {} : { writtenBySteps }) };
  const failed: StreamEvent = {
    type: "GatesFailed",
    purpose,
    ...refused,
    ...copyTrunkUnderWhenNamed(outcome),
    ...copyUnnoticedChangesWhenTold(outcome),
  };
  const isJoined = isJoiningJudgedByGates(state);
  const parkedOutside = isJoined ? [] : parkWhenOutsideCauseStands(state, outcome);
  if (parkedOutside.length > 0) return accept([failed, ...parkedOutside]);
  const again = askedAgain(state, purpose, outcome, policy);
  if (again.length > 0) return accept(again);
  if (isJoined) return accept([undoJoining(state, { kind: "gate", gate, detail })]);
  return accept([
    failed,
    ...sayHowMendOfRefusalGoes(state, outcome, policy),
    ...takeNextRung(state, policy, { kind: refusedAs, ...refused }),
  ]);
}

function isAnswerOfMovedTrunk({ outcome }: CommandOf<"ReportIntegration">): boolean {
  return outcome.kind === "rebased" || outcome.kind === "conflict" || outcome.kind === "joined";
}

export function onIntegrationReport(
  round: StreamState,
  command: CommandOf<"ReportIntegration">,
  policy: Held,
): Decision {
  const isJudgedOnTop =
    round.status === "reverifying" || round.status === "proving" || isOwedRoundAwaited(round);
  const isPutElsewhere = isJudgedOnTop && isAnswerOfMovedTrunk(command);
  if (round.status !== "integrating" && !isPutElsewhere) return reject(round, "stale_report");
  switch (command.outcome.kind) {
    case "merged":
      return accept([{ type: "StreamMerged", ...copyHowStreamEntered(command.outcome) }]);
    case "rebased": {
      const { head, onto } = command.outcome;
      return accept([{ type: "StreamRebased", head, ...(onto === undefined ? {} : { onto }) }]);
    }
    case "conflict": {
      if (isJoiningJudgedByGates(round)) return accept([undoJoining(round, { kind: "clashed_again" })]);
      const { clashing } = command.outcome;
      const clashed = { kind: "conflict", ...(clashing === undefined ? {} : { clashing }) } as const;
      return accept(takeNextRung(round, policy, { ...clashed, ...copyWhyJoiningWasRefused(round) }));
    }
    case "joined": {
      if (isJoiningJudgedByGates(round)) return accept([undoJoining(round, { kind: "clashed_again" })]);
      const { kind: _kind, ...joined } = command.outcome;
      return accept([{ type: "ClashJoined", ...joined }]);
    }
    case "gates_next":
      return accept([{ type: "EntryGatesAwaited" }]);
    case "round_owed":
      return accept([{ type: "OwedRoundAwaited" }]);
  }
}

/**
 * Where the record of the change is seen is said while the trunk is asked to take the stream,
 * which is when the record is opened, found or opened again. The stream waits for none of it and
 * goes on as it was. Said again of the same address, as by a process that died before it knew it
 * had said so, it adds nothing: the log holds each address of the record once in a row.
 */
export function onRecord(state: StreamState, command: CommandOf<"RecordChange">): Decision {
  if (state.status !== "integrating") return reject(state, "unexpected_command");
  if (state.record?.address === command.record.address) return accept([]);
  return accept([{ type: "ChangeRecorded", record: command.record }]);
}
