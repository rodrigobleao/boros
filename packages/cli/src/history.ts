import { countWithNoun, oneLine, type StoredEvent } from "@boros/application";
import { type Actor, type Finding, type Judges, type RunUsage, type Tier, totalTokens } from "@boros/kernel";
import { costShown, durationShown, tokensShown } from "./format.ts";
import { saidOfOrder } from "./history-orders.ts";
import { byShown, heldShown, nextShown, routeShown } from "./history-routes.ts";
import { shortCommitShown, whoOf } from "./history-words.ts";

/** What sets the output of a gate under the line of its event. */
const OUTPUT_INDENT = "  ";

const ESCAPE = "\u001b";
const BELL = "\u0007";

/**
 * What a program writes to colour, move or name a terminal: `ESC [ ... letter`, and `ESC ] ... BEL`.
 * The text of an agent or of a gate is not trusted to command the terminal of whoever reads it.
 */
const TERMINAL_SEQUENCES = new RegExp(
  `${ESCAPE}\\[[0-?]*[ -/]*[@-~]|${ESCAPE}\\][^${BELL}${ESCAPE}]*(?:${BELL}|${ESCAPE}\\\\)?`,
  "g",
);

/** Characters that are not seen and may command a terminal or reorder a line: controls and format marks. */
const UNSEEN = /[\p{Cc}\p{Cf}]/gu;

/** The step a person counts is one more than the index the kernel keeps. */
const FIRST_STEP_NUMBER_OFFSET = 1;

const CHECKS_AT_REMOTE = "the checks at the remote";

/** Text that only shows: without the sequences that command a terminal, and without what is left of them. */
export function withoutTerminalSequences(text: string): string {
  return text.replace(TERMINAL_SEQUENCES, "").replace(UNSEEN, "");
}

/** Everything a gate printed, one string per visible line, in order, each indented under its event. */
function gateOutput(detail: string): string[] {
  return (
    detail
      .replace(TERMINAL_SEQUENCES, "")
      .split(/[\r\n]+/)
      // White space is collapsed before the unseen marks go, so a tab between words is a space, not a join.
      .map((line) => oneLine(oneLine(line).replace(UNSEEN, "")))
      .filter((line) => line !== "")
      .map((line) => `${OUTPUT_INDENT}${line}`)
  );
}

/**
 * The lines that follow an event: what a refusing gate printed, what a request of boros itself rests
 * on, or what shows a diagnosis and what it advises.
 */
function outputOf(event: StoredEvent["body"]): string[] {
  switch (event.type) {
    case "GatesFailed":
    case "GatesAskedAgain":
    case "TrunkFailed":
    case "TrunkAskedAgain":
      return gateOutput(event.detail);
    case "StreamOpened":
      return (event.evidence ?? []).map(
        (fact) => `${OUTPUT_INDENT}rests on: ${withoutTerminalSequences(oneLine(fact))}`,
      );
    case "StepDiagnosed":
      // A diagnosis is told in lines, as it was written: what shows the cause may quote what a command printed.
      return [...gateOutput(`what shows it: ${event.evidence}`), ...gateOutput(`advice: ${event.advice}`)];
    default:
      return [];
  }
}

/** The events of the two rungs of the ladder that only ask: a diagnosis, and a new plan of what is left. */
type RungEvent = Extract<
  StoredEvent["body"],
  {
    type:
      | "DiagnosisStarted"
      | "StepDiagnosed"
      | "DiagnosisFailed"
      | "DiagnosisPostponed"
      | "ReplanningStarted"
      | "StreamReplanned"
      | "ReplanningFailed"
      | "ReplanningPostponed";
  }
>;

/** Up to which tier a request lets its change into the trunk by itself, when it said so, in the word of the request. */
function autonomyShown(autonomy: Tier | undefined): string {
  return autonomy === undefined ? "" : `, autonomy ${autonomy}`;
}

function stepShown(step: number, attempt: number): string {
  return `step ${step + FIRST_STEP_NUMBER_OFFSET}, attempt ${attempt}`;
}

type EndedRun = Extract<
  StoredEvent["body"],
  { type: "RunSucceeded" | "RunFailed" | "RunWithoutTurn" | "RunPostponed" }
>;

function endedRunShown({ step, attempt, base }: EndedRun): string {
  return `${stepShown(step, attempt)}${base === undefined ? "" : `, base ${shortCommitShown(base)}`}`;
}

type RoundPassed = Extract<StoredEvent["body"], { type: "GatesPassed" }>;

function roundPassedShown({ purpose, commit, gates, remote }: RoundPassed): string {
  const judged = commit === undefined ? "" : ` at ${shortCommitShown(commit)}`;
  const names = gates?.length === 0 ? ["no gate"] : [...(gates ?? [])];
  if (remote) names.push(CHECKS_AT_REMOTE);
  return `gates passed (${purpose})${judged}${names.length === 0 ? "" : `: ${names.join(", ")}`}`;
}

function judgesShown(judges: Judges): string {
  const parts = [];
  if (judges.checks.length > 0) parts.push(`checks ${judges.checks.join(", ")}`);
  if (judges.tests.length > 0) parts.push(`tests ${judges.tests.join(", ")}`);
  return parts.join("; ");
}

function findingShown(finding: Finding): string {
  const where = finding.line === undefined ? finding.path : `${finding.path}:${finding.line}`;
  return `${where} ${oneLine(finding.problem)}`;
}

function consumed(usage: RunUsage): string {
  const tokens = `${tokensShown(totalTokens(usage))} tokens`;
  const parts = [tokens, costShown(usage.costMicroUsd), durationShown(usage.durationMs)];
  if (usage.model !== undefined) parts.push(`answered by ${oneLine(usage.model)}`);
  return `consumed ${parts.join(", ")}`;
}

function until(instant: number): string {
  return new Date(instant).toISOString();
}

type Granted = Extract<StoredEvent["body"], { type: "StepRetryGranted" }>;

/** What a step is given another try after, in words: the kinds of failure as the log names them. */
const AFTER: Readonly<Record<Granted["feedback"]["kind"], string>> = {
  run_failed: "a run that gave up",
  gate_failed: "a gate that refused",
  review_rejected: "a review that found problems",
  conflict: "a trunk that took the same lines",
  broken_after_rebase: "a trunk that moved under the work and broke it",
};

/** Whose hands a retry puts the step in, when they are not the ones it was in, and where they start from. */
function handedTo(event: Granted): string {
  const rescue = event.rescue ? ", handed to the rescue" : "";
  const contender =
    event.contender === undefined
      ? ""
      : `, handed to contender ${event.contender + FIRST_STEP_NUMBER_OFFSET}`;
  return `${rescue}${contender}${event.clean ? ", from the last commit that passed" : ""}`;
}

/** The step an event is about, as a person counts it. */
function stepNamed(step: number): string {
  return `step ${step + FIRST_STEP_NUMBER_OFFSET}`;
}

/** What an event of a diagnosis or of a new plan of what is left says. */
function saidOfRung(event: RungEvent): string {
  switch (event.type) {
    case "DiagnosisStarted":
      return `diagnosis started, ${stepNamed(event.step)}, after ${AFTER[event.feedback.kind]}, by ${routeShown(event.route)}`;
    case "StepDiagnosed":
      return `${stepNamed(event.step)} diagnosed: ${oneLine(event.cause)}`;
    case "DiagnosisFailed":
      return `diagnosis failed, ${stepNamed(event.step)}: ${oneLine(event.why)}`;
    case "DiagnosisPostponed":
      return `diagnosis postponed, ${stepNamed(event.step)}, ${heldShown(event)} until ${until(event.until)}${nextShown(event.movesTo)}: ${oneLine(event.why)}`;
    case "ReplanningStarted":
      return `planning again from ${stepNamed(event.step)}, after ${AFTER[event.feedback.kind]}, by ${routeShown(event.route)}`;
    case "StreamReplanned":
      return `stream planned again from ${stepNamed(event.step)} in ${countWithNoun(event.steps.length, "step")}: ${event.steps.map(({ title }) => oneLine(title)).join("; ")}`;
    case "ReplanningFailed":
      return `planning again failed: ${oneLine(event.why)}`;
    case "ReplanningPostponed":
      return `planning again postponed, ${heldShown(event)} until ${until(event.until)}${nextShown(event.movesTo)}: ${oneLine(event.why)}`;
  }
}

/**
 * What an event says, in words, without when it happened and without what its session consumed. The
 * event that opens a stream says who asked for it, and one that an order left says who gave it.
 */
function said(event: StoredEvent["body"], actor: Actor, before?: StoredEvent["body"]): string {
  switch (event.type) {
    case "StreamOpened":
      return `stream opened by ${whoOf(actor)}${autonomyShown(event.autonomy)}: ${oneLine(event.intent)}`;
    case "PlanningStarted":
      return `planning started ${byShown(event)}`;
    case "PlanningFailed":
      return `planning failed: ${oneLine(event.why)}`;
    case "PlanningPostponed":
      return `planning postponed, ${heldShown(event)} until ${until(event.until)}: ${oneLine(event.why)}`;
    case "StreamPlanned":
      // A stream that brought its steps is opened by this event, and one that boros planned was opened before it.
      return `stream planned in ${countWithNoun(event.plan.length, "step")}${event.usage ? "" : ` by ${whoOf(actor)}`}${autonomyShown(event.autonomy)}: ${oneLine(event.intent)}`;
    case "RunStarted":
      return `run started, ${stepShown(event.step, event.attempt)}, ${byShown(event)}`;
    case "RunSucceeded":
      return `run succeeded, ${endedRunShown(event)}: ${oneLine(event.summary)}`;
    case "RunFailed":
      return `run failed, ${endedRunShown(event)}: ${oneLine(event.why)}`;
    case "RunWithoutTurn":
      return `run had no turn, ${endedRunShown(event)}: ${oneLine(event.why)}`;
    case "RunPostponed":
      return `run postponed, ${endedRunShown(event)}, ${heldShown(event)} until ${until(event.until)}: ${oneLine(event.why)}`;
    case "ChecksAwaited":
      return `gates of this machine passed (${event.purpose}), the checks at the remote are next`;
    case "GatesPassed":
      return roundPassedShown(event);
    case "GatesFailed":
      return `gates failed (${event.purpose}), gate ${event.gate}`;
    case "GatesAskedAgain":
      return `gates failed (${event.purpose}), gate ${event.gate}, asked again`;
    case "StepRetryGranted":
      return `retry granted, ${stepShown(event.step, event.attempt)}, after ${AFTER[event.feedback.kind]}${handedTo(event)}`;
    case "DiagnosisStarted":
    case "StepDiagnosed":
    case "DiagnosisFailed":
    case "DiagnosisPostponed":
    case "ReplanningStarted":
    case "StreamReplanned":
    case "ReplanningFailed":
    case "ReplanningPostponed":
      return saidOfRung(event);
    case "StepSealed":
      return `step ${event.step + FIRST_STEP_NUMBER_OFFSET} sealed at ${shortCommitShown(event.commit)}`;
    case "ChangeAssessed": {
      const size = `${countWithNoun(event.files, "file")}, ${countWithNoun(event.lines, "line")}`;
      const reviewer = event.reviewer ? `, reviewer ${routeShown(event.reviewer)}` : "";
      const judges = event.judges ? `, judges ${judgesShown(event.judges)}` : "";
      return `change assessed at ${shortCommitShown(event.head)}, tier ${event.tier}, ${size}${reviewer}${judges}: ${oneLine(event.because)}`;
    }
    case "ReviewPassed":
      return `review passed, round ${event.round}`;
    case "ReviewRejected":
      return `review rejected, round ${event.round}: ${event.findings.map(findingShown).join("; ")}`;
    case "ReviewFailed":
      return `review failed, round ${event.round}: ${oneLine(event.why)}`;
    case "ReviewPostponed":
      return `review postponed, round ${event.round}, ${heldShown(event)} until ${until(event.until)}${nextShown(event.movesTo)}: ${oneLine(event.why)}`;
    case "StreamRebased":
      return `stream rebased to ${shortCommitShown(event.head)}`;
    case "StreamMerged":
      return `stream merged at ${shortCommitShown(event.commit)}`;
    case "StreamStopping":
    case "WorkStopped":
    case "StreamParked":
    case "StreamResumed":
    case "StreamAuthorized":
      return saidOfOrder(event, actor, before);
    // Nobody gave an order: boros found that the word of the owner holds for the repaired change.
    case "AuthorizationHeld":
      return `change at ${shortCommitShown(event.head)} let in under the authorization given at ${shortCommitShown(event.from)}`;
    case "ChangeRecorded":
      return `change recorded at ${event.record.address}`;
    case "TrunkAskedAgain":
      return `trunk refused after the merge, gate ${event.gate}, asked again`;
    case "TrunkPassed":
      return "trunk read green after the merge";
    case "TrunkFailed":
      return `trunk read red after the merge, gate ${event.gate}`;
    case "TrunkUnread":
      return `trunk not read after the merge: ${oneLine(event.why)}`;
  }
}

/** What the session behind an event consumed, when the event carries it. */
function usageOf(event: StoredEvent["body"]): RunUsage | undefined {
  switch (event.type) {
    case "PlanningFailed":
    case "PlanningPostponed":
    case "StreamPlanned":
    case "RunSucceeded":
    case "RunFailed":
    case "RunWithoutTurn":
    case "RunPostponed":
    case "StepDiagnosed":
    case "DiagnosisFailed":
    case "DiagnosisPostponed":
    case "StreamReplanned":
    case "ReplanningFailed":
    case "ReplanningPostponed":
    case "ReviewPassed":
    case "ReviewRejected":
    case "ReviewFailed":
    case "ReviewPostponed":
    case "WorkStopped":
      return event.usage;
    default:
      return undefined;
  }
}

/**
 * One line per event, in the order given, and under a refusing gate what it printed: when it happened, what it says, and what its session
 * consumed. Nothing of a line can command the terminal it is written to.
 */
export function historyLines(history: readonly StoredEvent[]): string[] {
  return history.flatMap(({ meta, body }, index) => {
    const usage = usageOf(body);
    const tail = usage ? `  (${withoutTerminalSequences(consumed(usage))})` : "";
    const line = said(body, meta.actor, history[index - 1]?.body);
    return [`${until(meta.occurredAt)}  ${withoutTerminalSequences(line)}${tail}`, ...outputOf(body)];
  });
}
