import { areBothRoundsAwaited, isUnheldRoundBesideChecks, type StreamId, totalTokens } from "@boros/kernel";
import { clipTo } from "../agent/ask-runtime.ts";
import { autonomyNamed, ownOpening, restingOn, sessionsOf, stateOf, usageOf } from "../log/history.ts";
import { refusalsNotRepeated } from "../log/refused-change.ts";
import type { StoredEvent } from "../ports.ts";
import type { ProjectConfig } from "../project/project.ts";
import { leaveOutComments } from "../shared/comments-in-intent.ts";
import { replaceFactsInIntent } from "./facts-in-intent.ts";

/** A forge shows the title of a record on one line of a list, and a longer one is cut there anyway. */
const MAX_RECORD_TITLE_CHARS = 120;

/** How much of what was asked a record repeats: enough to say what the change is for, never a page. */
const MAX_ASKED_CHARS = 1_500;

const MAX_GATES_NAMED = 10;

/** The step a person counts is one more than the index of the step in its plan. */
const FIRST_STEP_NUMBER = 1;

/** What starts each line of a text that Markdown shows letter by letter. */
const VERBATIM = "    ";

/** What Markdown puts around a few words to show them letter by letter, and what stands in for it inside them. */
const CODE_MARK = "`";
const IN_PLACE_OF_CODE_MARK = "'";

/**
 * A text of several lines, shown letter by letter. Someone outside boros wrote what was asked, and
 * shown this way nothing in it calls a person, points at another issue or passes for words of boros.
 */
function verbatim(text: string): string {
  const lines = text.replaceAll("\r", "").split("\n");
  return lines.map((line) => `${VERBATIM}${line}`).join("\n");
}

/** A few words that boros did not choose, such as a title or the name of a gate, on one line and shown letter by letter. */
function shown(text: string): string {
  const oneLine = text.replaceAll(/\s+/g, " ").replaceAll(CODE_MARK, IN_PLACE_OF_CODE_MARK);
  return `${CODE_MARK}${oneLine}${CODE_MARK}`;
}

/**
 * The title of a record: the first line of what was asked, or the name of the stream when that line
 * says nothing. A list of streams names each one by the same line.
 */
export function titleOf(stream: StreamId, intent: string): string {
  const first = intent.trim().split("\n", 1).join("").trim();
  return first === "" ? `The stream ${stream}` : clipTo(first, MAX_RECORD_TITLE_CHARS);
}

function gatesShownUpToLimit(names: readonly string[]): string {
  const named = names.slice(0, MAX_GATES_NAMED).map(shown).join(", ");
  return names.length > MAX_GATES_NAMED ? `${named}, and ${names.length - MAX_GATES_NAMED} more` : named;
}

/**
 * The gates that refused the work and passed when they were asked again on the same work, each
 * named once, in the order they first refused. A refusal that repeated sent the work back, and
 * the work that enters is not the work it refused.
 */
function askedAgain(history: readonly StoredEvent[]): string[] {
  const refusals = refusalsNotRepeated(history).map((event) => event.body);
  // unobservable: types: only the types need it, since every one of these refusals is of gates that were asked again
  const names = refusals.flatMap((body) => (body.type === "GatesAskedAgain" ? [body.gate] : []));
  const once = [...new Set(names)];
  if (once.length === 0) return [];
  return [`- Asked again after a refusal that did not repeat: ${gatesShownUpToLimit(once)}.`];
}

const REMOTE_CHECKS_PASSED = "- The checks at its remote: passed.";

function passedByProjectFile(project: ProjectConfig): string[] {
  return [
    "- The gates of the project: passed.",
    ...(project.checks === undefined ? [] : [REMOTE_CHECKS_PASSED]),
  ];
}

type PassedRound = Extract<StoredEvent["body"], { readonly type: "GatesPassed" }>;

function sayCommitJudged({ commit }: PassedRound): string {
  return commit === undefined ? "" : ` at the commit ${commit}`;
}

function hadLastGatesPassedBeforeChecks(history: readonly StoredEvent[]): boolean {
  const lastPass = history.findLastIndex(({ body }) => body.type === "GatesPassed");
  const before = stateOf(history.slice(0, lastPass));
  return isUnheldRoundBesideChecks(before) && !areBothRoundsAwaited(before);
}

function findStandingPassOfLastGates(history: readonly StoredEvent[]): PassedRound | undefined {
  const passes = history.flatMap(({ body }) => (body.type === "GatesPassed" ? [body] : []));
  const considered = hadLastGatesPassedBeforeChecks(history) ? passes.slice(0, -1) : passes;
  const last = considered.at(-1);
  return last?.purpose === "entry" ? last : undefined;
}

function entryGatesPassed(history: readonly StoredEvent[]): string[] {
  const pass = findStandingPassOfLastGates(history);
  if (pass?.gates === undefined || pass.gates.length === 0) return [];
  return [
    `- The last gates before the trunk, which no sandbox held, that passed${sayCommitJudged(pass)}: ${gatesShownUpToLimit(pass.gates)}.`,
  ];
}

function gatesAndChecksPassed(project: ProjectConfig, history: readonly StoredEvent[]): string[] {
  const round = history.findLast(({ body }) => body.type === "GatesPassed" && body.purpose !== "entry")?.body;
  if (round?.type !== "GatesPassed" || round.gates === undefined) return passedByProjectFile(project);
  const names =
    round.gates.length === 0 ? "none, since the project had none" : gatesShownUpToLimit(round.gates);
  return [
    `- The gates of the project that passed${sayCommitJudged(round)}: ${names}.`,
    ...(round.remote === true ? [REMOTE_CHECKS_PASSED] : []),
  ];
}

/**
 * What the tier of the change is and what its review said, from the last time the change was
 * assessed on: a stream that clashed with the trunk goes its whole way again, and what counts is
 * what was said of the change that enters. The findings of the rounds before are counted, never
 * repeated: an agent wrote them, and they may quote anything. How the tier came to enter is said
 * too: the request named up to which tier its change enters by itself, or someone let it in afterwards,
 * at this commit or at the one that its repair for a trunk that took other work first replaced.
 */
function tierAndReview(history: readonly StoredEvent[]): string[] {
  const at = history.findLastIndex(({ body }) => body.type === "ChangeAssessed");
  const assessed = history[at]?.body;
  if (assessed?.type !== "ChangeAssessed") return [];
  const since = history.slice(at).map((event) => event.body);
  const approved = since.findLast((body) => body.type === "ReviewPassed");
  const round =
    approved?.type === "ReviewPassed" ? `approved at round ${approved.round}` : "none, at this tier";
  const findings = history.flatMap(({ body }) => (body.type === "ReviewRejected" ? body.findings : []));
  const named = autonomyNamed(history);
  return [
    `- Risk tier: ${assessed.tier}. ${shown(assessed.because)}`,
    ...(named === undefined
      ? []
      : [`- The request lets a change of up to ${named} into the trunk by itself.`]),
    `- Review by another model: ${round}.`,
    ...(findings.length > 0
      ? [`- Findings of earlier rounds, answered before the approval: ${findings.length}.`]
      : []),
    ...letInBy(since),
  ];
}

/**
 * Who let the change in, when its tier is above what its request lets in by itself: whoever answers
 * for the project, at this commit, or at an earlier one when the change since was only repaired for
 * a trunk that took other work first and that word holds for it.
 */
function letInBy(since: readonly StoredEvent["body"][]): string[] {
  const held = since.findLast((body) => body.type === "AuthorizationHeld");
  if (held?.type === "AuthorizationHeld") {
    return [
      `- Let into the trunk under the authorization that whoever answers for the project gave at the earlier commit ${held.from}: since then the change was only repaired for a trunk that took other work first, and is not above what was let in.`,
    ];
  }
  if (!since.some((body) => body.type === "StreamAuthorized")) return [];
  return [
    "- Let into the trunk afterwards by whoever answers for the project: its tier is above what its request lets in by itself.",
  ];
}

/**
 * What the record of a change says when boros asked for the change by itself: that it did, and from
 * how many facts. The facts stay in the log: they may quote a reviewer or name a folder of this
 * machine, which a record never holds.
 */
function askedByItself(history: readonly StoredEvent[]): string[] {
  const opened = ownOpening(history);
  if (opened === undefined) return [];
  const facts = restingOn(opened).length;
  return [
    `boros asked for this by itself, from what it measured in the work of the project: ${facts} facts, which are in its log.`,
    "",
  ];
}

/**
 * The title and the text of the record of a change, made from the log of its stream by this code
 * and by no model: the same log gives the same text. It says what was asked, the steps, what the
 * gates, the checks and the review said, and what the work consumed.
 *
 * A record is read by whoever reads the repository of the project. It never holds what a gate
 * printed, what a reviewer wrote, who asked, or a folder of this machine. Every word that boros
 * did not choose is shown letter by letter.
 */
export function recordTextOf(
  project: ProjectConfig,
  stream: StreamId,
  history: readonly StoredEvent[],
): { readonly title: string; readonly body: string } {
  const planned = history.findLast(({ body }) => body.type === "StreamPlanned")?.body;
  const intent = replaceFactsInIntent(planned?.type === "StreamPlanned" ? planned.intent : "", history);
  const steps = planned?.type === "StreamPlanned" ? planned.plan : [];
  const body = [
    `boros takes the stream ${shown(stream)} into the trunk with this change. This is its record: nobody approves it here, and what judged it is said below.`,
    "",
    "What was asked:",
    "",
    verbatim(clipTo(leaveOutComments(intent).trim(), MAX_ASKED_CHARS)),
    "",
    ...askedByItself(history),
    "The steps:",
    "",
    ...steps.map((step, index) => `${index + FIRST_STEP_NUMBER}. ${shown(step.title)}`),
    "",
    "What judged it:",
    "",
    ...gatesAndChecksPassed(project, history),
    ...entryGatesPassed(history),
    ...askedAgain(history),
    ...tierAndReview(history),
    "",
    "What it cost:",
    "",
    `- Sessions of an agent: ${sessionsOf(history)}`,
    `- Tokens: ${totalTokens(usageOf(history))}`,
  ].join("\n");
  return { title: titleOf(stream, intent), body };
}
