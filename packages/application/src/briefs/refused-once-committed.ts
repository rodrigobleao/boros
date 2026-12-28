import type { Feedback, Plan } from "@boros/kernel";

type BrokenOnTop = Extract<Feedback, { kind: "broken_after_rebase" }>;
type RefusedChange = Extract<Feedback, { kind: "change_refused" }>;
type WhoseWork = "The work" | "Your work";

export type JudgeOfWholeChange = "checks_at_remote" | "entry_gates";

export type WholeChange = Readonly<{ trunk: string; plan: Plan }>;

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

function describeWholeChange({ trunk, plan }: WholeChange, writtenBySteps: readonly number[]): string {
  const steps = listStepsByNumber(plan);
  const behind = steps.filter((_, index) => writtenBySteps.includes(index));
  return [
    "The steps of the whole change, each one done and committed:",
    ...steps,
    tellHowToSeeEveryStep(trunk),
    ...(behind.length === 0 ? [LINES_ARE_OF_NO_STEP] : [LINES_ARE_OF_STEPS, ...behind]),
    "You may mend the work of any step, and not only of the last one.",
  ].join("\n");
}

function joinWithWholeChange(
  refusal: string,
  { writtenBySteps = [] }: BrokenOnTop | RefusedChange,
  refusedWhole: WholeChange | undefined,
  whatToDo: string,
): string {
  const whole = refusedWhole === undefined ? [] : [describeWholeChange(refusedWhole, writtenBySteps)];
  return [refusal, ...whole, whatToDo].join("\n");
}

export function describeWorkBrokenOnTop(feedback: BrokenOnTop, whose: WhoseWork): string {
  return [
    `${whose} of this request was done, checked and read. Then the trunk took other work and moved under it, and ${whose.toLowerCase()} was put on top of the trunk as it is now, with no clash of lines. There the check ${feedback.gate} refused it. The end of what the check printed:`,
    feedback.detail,
  ].join("\n");
}

const PASS_ON_TOP =
  "It is in this folder, on top of the trunk. Make the work pass the checks on top of the trunk as it is now, and keep what the trunk did.";

export function askToMendWorkOnTop(
  feedback: BrokenOnTop,
  whose: WhoseWork,
  refusedWhole: WholeChange | undefined,
): string {
  const refusal = describeWorkBrokenOnTop(feedback, refusedWhole === undefined ? whose : "The work");
  return joinWithWholeChange(refusal, feedback, refusedWhole, PASS_ON_TOP);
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

export function askToMendRefusedChange(
  feedback: RefusedChange,
  refusedWhole: WholeChange | undefined,
  judge?: JudgeOfWholeChange,
): string {
  const refusal = describeRefusedChange(feedback, judge);
  return joinWithWholeChange(refusal, feedback, refusedWhole, PASS_AS_A_WHOLE);
}
