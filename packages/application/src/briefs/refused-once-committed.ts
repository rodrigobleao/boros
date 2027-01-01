import type { Feedback, Plan } from "@boros/kernel";
import type { AnsweredShortMend } from "../log/refused-change.ts";
import type { WorkOnNewerTrunk } from "./newer-trunk.ts";

export type BrokenOnTop = Extract<Feedback, { kind: "broken_after_rebase" }>;
export type RefusedChange = Extract<Feedback, { kind: "change_refused" }>;
export type WhoseWork = "The work" | "Your work";

export type JudgeOfWholeChange = "checks_at_remote" | "entry_gates";

export type WholeChange = Readonly<{ trunk: string; plan: Plan; isOneCommit?: boolean }>;

type ToldWithRefusal = Readonly<{
  refusedWhole?: WholeChange | undefined;
  judgeOfChange?: JudgeOfWholeChange | undefined;
  onNewerTrunk?: WorkOnNewerTrunk | undefined;
}>;

export function listStepsByNumber(plan: Plan): string[] {
  return plan.map(({ title }, index) => `${index + 1}. ${title}`);
}

export function tellHowToSeeEveryStep(trunk: string): string {
  return `See the work of all of them with: git diff ${trunk}...HEAD`;
}

const LINES_ARE_OF_STEPS =
  "The refusal names lines of the change. These steps wrote them, or changed the files they are in:";

const LINES_ARE_OF_NO_STEP =
  "As far as boros can tell, the refusal names no line of the change that one of these steps wrote.";

const LINES_ARE_OF_ONE_COMMIT =
  "The work of these steps was one commit when the check judged it, so boros cannot tell which of them wrote the lines that the refusal names.";

const HOW_TO_SEE_WORK_NO_COMMIT_HOLDS =
  "No commit holds the work of these steps now. See it with: git diff HEAD\nThat leaves out the files they added, which this names: git status --untracked-files=all";

function listStepsBehindRefusal(
  { plan, isOneCommit }: WholeChange,
  writtenBySteps: readonly number[],
): string[] {
  if (isOneCommit) return [LINES_ARE_OF_ONE_COMMIT];
  const behind = listStepsByNumber(plan).filter((_, index) => writtenBySteps.includes(index));
  return behind.length === 0 ? [LINES_ARE_OF_NO_STEP] : [LINES_ARE_OF_STEPS, ...behind];
}

function describeWholeChange(
  whole: WholeChange,
  writtenBySteps: readonly number[],
  isCommitted: boolean,
): string {
  return [
    `The steps of the whole change, each one done${isCommitted ? " and committed" : ""}:`,
    ...listStepsByNumber(whole.plan),
    isCommitted ? tellHowToSeeEveryStep(whole.trunk) : HOW_TO_SEE_WORK_NO_COMMIT_HOLDS,
    ...listStepsBehindRefusal(whole, writtenBySteps),
    "You may mend the work of any step, and not only of the last one.",
  ].join("\n");
}

function joinWithWholeChange(
  refusal: string,
  { writtenBySteps = [] }: BrokenOnTop | RefusedChange,
  { refusedWhole, onNewerTrunk }: ToldWithRefusal,
  whatToDo: string,
): string {
  const isCommitted = onNewerTrunk === undefined;
  const whole =
    refusedWhole === undefined ? [] : [describeWholeChange(refusedWhole, writtenBySteps, isCommitted)];
  return [refusal, ...whole, whatToDo].join("\n");
}

export function describeWorkBrokenOnTop(
  feedback: BrokenOnTop,
  whose: WhoseWork,
  whichTrunk: "as it is now" | "as it was then" = "as it is now",
): string {
  return [
    `${whose} of this request was done, checked and read. Then the trunk took other work and moved under it, and ${whose.toLowerCase()} was put on top of the trunk ${whichTrunk}, with no clash of lines. There the check ${feedback.gate} refused it. The end of what the check printed:`,
    feedback.detail,
  ].join("\n");
}

const PASS_ON_TOP =
  "It is in this folder, on top of the trunk. Make the work pass the checks on top of the trunk as it is now, and keep what the trunk did.";

export function askToMendWorkOnTop(feedback: BrokenOnTop, whose: WhoseWork, told: ToldWithRefusal): string {
  const refusal = describeWorkBrokenOnTop(
    feedback,
    told.refusedWhole === undefined ? whose : "The work",
    told.onNewerTrunk === undefined ? "as it is now" : "as it was then",
  );
  return joinWithWholeChange(refusal, feedback, told, PASS_ON_TOP);
}

const HOW_WHOLE_CHANGE_WAS_JUDGED: Readonly<Record<JudgeOfWholeChange, string>> = {
  checks_at_remote: "the checks at the project's remote judged the whole change",
  entry_gates:
    "the last gates before the trunk, which run on the machine of boros with no sandbox and are not among the checks of this step, judged the whole change",
};

export function describeRefusedChange(
  { gate, detail }: RefusedChange,
  judge: JudgeOfWholeChange = "checks_at_remote",
): string {
  return `Every step of this request was done and committed. Then ${HOW_WHOLE_CHANGE_WAS_JUDGED[judge]}, and the check ${gate} refused it. The end of what the check printed:\n${detail}`;
}

const PASS_AS_A_WHOLE =
  "The work of every step is in this folder. Start from it and make the checks pass, whichever step the refused lines are of.";

export function askToMendRefusedChange(feedback: RefusedChange, told: ToldWithRefusal): string {
  const refusal = describeRefusedChange(feedback, told.judgeOfChange);
  return joinWithWholeChange(refusal, feedback, told, PASS_AS_A_WHOLE);
}

export const FRAME_OF_SHORT_MEND =
  "You are mending one refusal of a change to this repository, and that is the whole of this step. The change is done and in this folder: only tests are missing.";

const TESTS_THAT_MEND = [
  "Write the tests that notice this: they pass on the code as it is, and at least one of them fails whenever a line is made wrong as told above.",
  "Change no other file, unless no test can hold a line, and take away or loosen no test that is there.",
].join("\n");

function introduceRefusedLines({ gate, lines }: AnsweredShortMend): string {
  return lines.length === 1
    ? `The check ${gate} refused the change: it made one line of it wrong, and no test failed. The line, and what was made wrong there:`
    : `The check ${gate} refused the change: it made ${lines.length} lines of it wrong, one wrong change at a time, and no test failed. The lines, and what was made wrong at each:`;
}

export function askForMissingTests(mend: AnsweredShortMend): string {
  const lines = mend.lines.map(({ path, line, wrong }) => `- ${path}, line ${line}: ${wrong}`);
  return [introduceRefusedLines(mend), ...lines, TESTS_THAT_MEND].join("\n");
}
