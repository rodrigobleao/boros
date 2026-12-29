import type {
  Continuation,
  Diagnosis,
  Finding,
  GateFailure,
  PartOfRequest,
  StepFailure,
} from "@boros/kernel";
import type { Brief } from "../agent/run-contract.ts";
import type { GateSpec } from "../project/project.ts";
import { diagnosisTold } from "./diagnosis-told.ts";
import { COMMIT_MESSAGE_WRITTEN_BY_BOROS } from "./done-by-boros.ts";
import { failureTold, refusalsTold } from "./earlier-tries-told.ts";
import { FIX_EACH, findingsOwedTold, listFindingsWithEvidence } from "./findings-told.ts";
import { listLinesThatHoldMarks } from "./marks-told.ts";
import type { WorkOnNewerTrunk } from "./newer-trunk.ts";
import { isLastPart } from "./part-told.ts";
import { tellNextRunToGoOn } from "./past-limit-told.ts";
import {
  askToMendRefusedChange,
  askToMendWorkOnTop,
  type BrokenOnTop,
  type JudgeOfWholeChange,
  type RefusedChange,
  type WholeChange,
  type WhoseWork,
} from "./refused-once-committed.ts";
import { type ChecksAtTheRemote, tellChecksAtTheRemote } from "./remote-checks-told.ts";

export type BriefInput = {
  readonly intent: string;
  readonly part?: PartOfRequest | undefined;
  readonly step: number;
  readonly steps: number;
  readonly title: string;
  readonly instructions: string;
  readonly designNotes?: string | undefined;
  readonly gates: readonly GateSpec[];
  readonly remoteChecks?: ChecksAtTheRemote | undefined;
  /** The commands that make the workspace ready, which run before the run and before the checks. */
  readonly setup?: readonly GateSpec[] | undefined;
  /** The files that a program makes, which a clash with the trunk takes as the trunk has them. */
  readonly generated?: readonly string[] | undefined;
  /** How to work on a step here: the text of the `implement` skill. */
  readonly guidance: string;
  readonly continues?: Continuation | undefined;
  /** Why the step kept failing, when that was asked and answered before this run. */
  readonly diagnosis?: Diagnosis | undefined;
  /** What the gates answered to the earlier attempts at the step, for a run that starts it again. */
  readonly refusals?: readonly GateFailure[] | undefined;
  readonly owed?: readonly Finding[] | undefined;
  readonly refusedWhole?: WholeChange | undefined;
  readonly judgeOfChange?: JudgeOfWholeChange | undefined;
  readonly onNewerTrunk?: WorkOnNewerTrunk | undefined;
};

const FRAME = "You are carrying out one step of a larger piece of work in this repository.";

const NO_CHECKS = "No automatic check runs on this step, so verify your work yourself before you finish.";

const CHECKS =
  "After your run ends, these checks are run on your work, in this order, and every one has to pass:";

export const CHECK_NOT_GIVEN_WHAT_IT_NEEDS =
  "A check that needs what this run is not given, such as a port, the list of processes or a place to write, fails here for that reason and not for the step's.";

const SETUP = "This folder was made ready with the commands below, and they run again before the checks:";

const REPORT =
  "End with your report: whether the step is done, you are blocked because the work itself cannot be done, what is left is out of your reach, or what stops you is a fault outside this folder that no change in it can mend; what you did or what stops you; each check you could not run here; each thing the step asks that you did not do; the reading you took where the step left a choice; and what you saw outside the step and left alone.";

const CUT_SHORT_HERE =
  "An earlier run of this step was cut short. Part of its work may be in this folder: look at what changed before you go on.";

const CUT_SHORT = "You were cut short. Go on with the step from where you stopped.";

const TAKEN_UP_SINCE = "The step was taken up again since. See first whether that still stops you.";

/** A part of a command as a person would type it: quoted only when it has to be. */
function shown(part: string): string {
  return /^[A-Za-z0-9_./:=@-]+$/.test(part) ? part : JSON.stringify(part);
}

export function commandsOf(commands: readonly GateSpec[]): string[] {
  return commands.map((gate) => `- ${gate.name}: \`${gate.command.map(shown).join(" ")}\``);
}

function isStepChecked({ gates, remoteChecks }: BriefInput): boolean {
  return gates.length > 0 || remoteChecks?.everyStep === true;
}

function describeChecksOfThisMachine({ gates, remoteChecks }: BriefInput): string {
  if (gates.length > 0) return [CHECKS, ...commandsOf(gates), CHECK_NOT_GIVEN_WHAT_IT_NEEDS].join("\n");
  return remoteChecks ? "" : NO_CHECKS;
}

function setupOf(setup: readonly GateSpec[]): string {
  return setup.length === 0 ? "" : [SETUP, ...commandsOf(setup)].join("\n");
}

const PUT_ON_THE_TRUNK = "The work is in this folder, put on top of the trunk as it is now.";

/** What an agent does with work that was put on top of a trunk that changed the same lines. */
const SETTLE_BOTH_VERSIONS = [
  "Where both changed the same lines, the file holds both versions, between lines that start with <<<<<<<, ======= and >>>>>>>.",
  "Make each of those files right: keep what the trunk did and what this request asks for, and leave none of those lines behind. Then make the checks pass.",
].join("\n");

const SETTLE_EACH = `${PUT_ON_THE_TRUNK} ${SETTLE_BOTH_VERSIONS}`;

/**
 * What an agent is told of the files that a program makes, when work clashed with the trunk: they
 * hold no marks to settle, and the command that makes them is run again if the dependencies changed.
 * Nothing when the project names none.
 */
function generatedTold(generated: readonly string[], setup: readonly GateSpec[]): string {
  if (generated.length === 0) return "";
  const files = generated.map((path) => `\`${path}\``).join(", ");
  const taken = `These files are made by a program: ${files}. Where this work and the trunk both changed one of them, it was taken as the trunk has it, with no marks to settle.`;
  const again =
    setup.length === 0
      ? ["It is made again by running the command that makes it."]
      : ["It is made again by running the command that makes it, one of these:", ...commandsOf(setup)];
  return [taken, ...again, "Run that command if your step changed the dependencies."].join("\n");
}

/** What an agent does with work that clashed with the trunk, with what the project's programs make. */
function settleOf({ generated = [], setup = [] }: BriefInput): string {
  return [SETTLE_EACH, generatedTold(generated, setup)].filter((part) => part.length > 0).join("\n");
}

const TRUNK_MOVED_SINCE =
  "The trunk took other work since, and the repair of a problem above needs what it holds now.";

const REFUSAL_MAY_COME_FROM_TRUNK =
  "The trunk took other work since, and what the check refused may come from what it holds now.";

const LINES_THAT_HOLD_MARKS =
  "These lines hold such a mark, and those files may hold more of them than are listed:";

type ToldWhereWorkIs = { readonly withoutClash: string; readonly withClash: string };

function tellWhereWorkIsNow(
  { onNewerTrunk, generated = [], setup = [] }: BriefInput,
  { withoutClash, withClash }: ToldWhereWorkIs,
): string[] {
  if (onNewerTrunk === undefined) return [];
  const marked = listLinesThatHoldMarks(onNewerTrunk.marksLeft);
  const placed = marked.length === 0 ? [withoutClash] : [withClash, LINES_THAT_HOLD_MARKS, ...marked];
  return [...placed, generatedTold(generated, setup)].filter((part) => part.length > 0);
}

function tellWorkOnNewerTrunk(input: BriefInput, whyItMatters: string): string[] {
  return tellWhereWorkIsNow(input, {
    withoutClash: `${whyItMatters}\n${PUT_ON_THE_TRUNK}`,
    withClash: `${whyItMatters}\n${SETTLE_EACH}`,
  });
}

function tellRefusalOnTop(feedback: BrokenOnTop, whose: WhoseWork, input: BriefInput): string {
  const placed = tellWhereWorkIsNow(input, { withoutClash: "", withClash: SETTLE_BOTH_VERSIONS });
  return [askToMendWorkOnTop(feedback, whose, input), ...placed].join("\n");
}

function tellRefusalOfWholeChange(feedback: RefusedChange, input: BriefInput): string {
  const placed = tellWorkOnNewerTrunk(input, REFUSAL_MAY_COME_FROM_TRUNK);
  return [askToMendRefusedChange(feedback, input), ...placed].join("\n");
}

const PASSES_IN_THIS_FOLDER = "The work of this step is in this folder and passes the checks.";
const PASSED_ON_AN_OLDER_TRUNK = "The work of this step passed the checks on an older trunk.";

const PUT_ASIDE =
  "That work was put aside. This folder is as it was before the step, and you start the step again.";

const TRIED = "This step was tried before, and what was tried did not pass.";

function feedbackToldToNewAgent(feedback: StepFailure, input: BriefInput): string {
  switch (feedback.kind) {
    case "run_failed":
      return `An earlier run of this step stopped and said: ${feedback.why}\nIts work, if any, is in this folder.`;
    case "past_limit":
      return tellNextRunToGoOn("An earlier run of this step", feedback, isStepChecked(input));
    case "out_of_reach":
      return `An earlier run of this step said that the only work left in it is outside what a run may change: ${feedback.why}\nIts work, if any, is in this folder.`;
    case "gate_failed":
      return [
        `An earlier run of this step left its work in this folder, and the check ${feedback.gate} refused it. The end of what the check printed:`,
        feedback.detail,
        "Start from the work that is here and make the checks pass.",
      ].join("\n");
    case "review_rejected":
      return [
        `${input.onNewerTrunk ? PASSED_ON_AN_OLDER_TRUNK : PASSES_IN_THIS_FOLDER} A review of it found these problems:`,
        listFindingsWithEvidence(feedback.findings),
        FIX_EACH,
        ...tellWorkOnNewerTrunk(input, TRUNK_MOVED_SINCE),
      ].join("\n");
    case "conflict":
      return `The work of this request was done, checked and read, and then the trunk took other work that changed the same lines.\n${settleOf(input)}`;
    case "broken_after_rebase":
      return tellRefusalOnTop(feedback, "The work", input);
    case "change_refused":
      return tellRefusalOfWholeChange(feedback, input);
  }
}

function feedbackToldToSameAgent(feedback: StepFailure, input: BriefInput): string {
  switch (feedback.kind) {
    case "run_failed":
      return `Your last run stopped and said: ${feedback.why}\nGo on with the step.`;
    case "past_limit":
      return tellNextRunToGoOn("Your last run", feedback, isStepChecked(input));
    case "out_of_reach":
      return `Your last run said that the only work left in this step is outside what a run may change: ${feedback.why}\nGo on with the step.`;
    case "gate_failed":
      return [
        `The check ${feedback.gate} refused your work. The end of what it printed:`,
        feedback.detail,
        "Fix it, and run again what of the check can run here.",
      ].join("\n");
    case "review_rejected":
      return [
        "A review of your work found these problems:",
        listFindingsWithEvidence(feedback.findings),
        FIX_EACH,
        ...tellWorkOnNewerTrunk(input, TRUNK_MOVED_SINCE),
      ].join("\n");
    case "conflict":
      return `The trunk took other work that changed the same lines as yours.\n${settleOf(input)}`;
    case "broken_after_rebase":
      return tellRefusalOnTop(feedback, "Your work", input);
    case "change_refused":
      return tellRefusalOfWholeChange(feedback, input);
  }
}

/**
 * What came of the runs before, in the words that fit where their work is: in this folder, or put
 * aside. A run that starts the step again is told that it does, also when it is told no failure.
 */
function lastRun({ feedback, clean }: Continuation, input: BriefInput): string {
  if (!clean) return feedback ? feedbackToldToNewAgent(feedback, input) : "";
  return `${feedback ? failureTold(feedback, input.judgeOfChange) : TRIED}\n${PUT_ASIDE}`;
}

function describeStopToNewAgent({ interrupted, faultOutside }: Continuation): string {
  if (faultOutside === undefined) return interrupted ? CUT_SHORT_HERE : "";
  return `An earlier run of this step said that what stopped it is outside this folder: ${faultOutside}\n${TAKEN_UP_SINCE} Part of its work may be in this folder: look at what changed before you go on.`;
}

function describeFaultToSameAgent(faultOutside: string): string {
  return `You said that what stopped you is outside this folder: ${faultOutside}\n${TAKEN_UP_SINCE} Then go on with the step from where you stopped.`;
}

function earlierRun(continues: Continuation, input: BriefInput, owed: string): string {
  const parts = [lastRun(continues, input), owed, describeStopToNewAgent(continues)];
  return parts.filter((part) => part.length > 0).join("\n\n");
}

/**
 * An agent that was cut short already heard the feedback, so it only needs to go on. One that
 * starts clean has no session to go on in: it did not do the work that the feedback speaks of.
 */
function followUpOf(continues: Continuation, input: BriefInput, owed: string): string | undefined {
  const { faultOutside } = continues;
  if (faultOutside !== undefined) return `${describeFaultToSameAgent(faultOutside)}\n\n${REPORT}`;
  if (continues.interrupted) return `${CUT_SHORT}\n\n${REPORT}`;
  if (continues.clean || !continues.feedback) return undefined;
  const told = feedbackToldToSameAgent(continues.feedback, input);
  return [told, owed, REPORT].filter((part) => part.length > 0).join("\n\n");
}

function tellRunOfPart(part: PartOfRequest | undefined): string {
  if (part === undefined) return "";
  const place = `The step below belongs to part ${part.number} of ${part.count} of that goal`;
  if (!isLastPart(part))
    return `${place}, and the other parts are carried out by other streams. Do what the step asks, and leave the rest of the goal to them.`;
  return `${place}, the last one. The other parts are carried out by other streams, and what they did is already in this folder. Do what the step asks, and nothing more of the goal unless a review of this work found that it is still missing.`;
}

/**
 * What an agent is told to carry out a step. It says what is wanted and how the work is judged,
 * and leaves the how to the agent. Everything else the agent needs, it reads in the repository.
 */
export function briefOf(input: BriefInput): Brief {
  const { intent, step, steps, title, instructions, setup, guidance, continues, diagnosis } = input;
  const refusals = refusalsTold(input.refusals ?? [], continues?.feedback);
  const owed = findingsOwedTold(input.owed ?? [], continues?.feedback);
  const opening = [
    FRAME,
    `The goal of the whole work:\n${intent}`,
    tellRunOfPart(input.part),
    `Step ${step + 1} of ${steps}: ${title}\n${instructions}`,
    describeChecksOfThisMachine(input),
    tellChecksAtTheRemote(input.remoteChecks),
    COMMIT_MESSAGE_WRITTEN_BY_BOROS,
    setupOf(setup ?? []),
    guidance.trim(),
    input.designNotes ?? "",
    ...(continues ? [earlierRun(continues, input, owed)] : []),
    refusals,
    diagnosisTold(diagnosis),
    REPORT,
  ]
    .filter((part) => part.length > 0)
    .join("\n\n");
  const followUp = continues ? followUpOf(continues, input, owed) : undefined;
  return followUp === undefined ? { opening } : { opening, followUp };
}
