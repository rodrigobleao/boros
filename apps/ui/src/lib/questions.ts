import type { InterviewQuestion, QuestionGroup } from "@boros/shared";

/*
 * The step-by-step form for a head's interview questions (ADR 0021): each group offers its combinations, then asks
 * its questions one by one; one review at the end sends everything as an ordinary chat message.
 */

export type Step =
  | { kind: "combinations"; groupIndex: number; group: QuestionGroup }
  /** `number` counts questions across groups, from 1. */
  | { kind: "question"; group: QuestionGroup; question: InterviewQuestion; number: number }
  | { kind: "review" };

export type Answer = { option: number } | { other: string };
export type Answers = Readonly<Record<string, Answer>>;

export interface FormState {
  step: number;
  answers: Answers;
}

export interface ReviewLine {
  id: string;
  /** The question as it is numbered in the review and in the message. */
  question: string;
  /** The chosen label or the free text; null without an answer. */
  answer: string | null;
}

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

export function stepsOf(groups: QuestionGroup[]): Step[] {
  const steps: Step[] = [];
  let number = 0;
  groups.forEach((group, groupIndex) => {
    steps.push({ kind: "combinations", groupIndex, group });
    for (const question of group.questions)
      steps.push({ kind: "question", group, question, number: ++number });
  });
  steps.push({ kind: "review" });
  return steps;
}

export const startForm = (): FormState => ({ step: 0, answers: {} });

export function currentStep(groups: QuestionGroup[], state: FormState): Step {
  return stepsOf(groups)[state.step] ?? { kind: "review" };
}

export function goNext(groups: QuestionGroup[], state: FormState): FormState {
  return { ...state, step: Math.min(state.step + 1, stepsOf(groups).length - 1) };
}

export function goBack(state: FormState): FormState {
  return { ...state, step: Math.max(state.step - 1, 0) };
}

export function chooseOption(state: FormState, id: string, option: number): FormState {
  return { ...state, answers: { ...state.answers, [id]: { option } } };
}

export function writeOther(state: FormState, id: string, other: string): FormState {
  return { ...state, answers: { ...state.answers, [id]: { other } } };
}

function answerText(question: InterviewQuestion, answer: Answer | undefined): string | null {
  if (!answer) return null;
  if ("other" in answer) return oneLine(answer.other) || null;
  return question.options[answer.option]?.label ?? null;
}

export function reviewLines(groups: QuestionGroup[], answers: Answers): ReviewLine[] {
  return groups
    .flatMap((g) => g.questions)
    .map((q, i) => ({
      id: q.id,
      question: `${i + 1}. ${oneLine(q.text)}`,
      answer: answerText(q, answers[q.id]),
    }));
}

export function missingQuestions(groups: QuestionGroup[], answers: Answers): string[] {
  return reviewLines(groups, answers)
    .filter((line) => line.answer === null)
    .map((line) => line.question);
}

/**
 * Fill every answer of a group from one of its combinations: a question the combination does not cover keeps the
 * user's answer, or takes the recommended option. Then jump to the first group still missing an answer, or to the
 * review when there is none.
 */
export function chooseCombination(
  groups: QuestionGroup[],
  state: FormState,
  groupIndex: number,
  combinationIndex: number,
): FormState {
  const group = groups[groupIndex];
  const combination = group?.combinations[combinationIndex];
  if (!group || !combination) return state;
  const answers: Record<string, Answer> = { ...state.answers };
  for (const q of group.questions) {
    const covered = combination.answers[q.id];
    if (covered !== undefined) answers[q.id] = { option: covered };
    else if (answerText(q, answers[q.id]) === null) answers[q.id] = { option: q.recommended };
  }
  const steps = stepsOf(groups);
  const unfinished = steps.findIndex(
    (s) => s.kind === "combinations" && missingQuestions([s.group], answers).length > 0,
  );
  return { step: unfinished === -1 ? steps.length - 1 : unfinished, answers };
}

/** The user message that answers the questions, one line each; null while an answer is missing. */
export function answerMessage(groups: QuestionGroup[], answers: Answers): string | null {
  if (missingQuestions(groups, answers).length > 0) return null;
  return reviewLines(groups, answers)
    .map((line) => `${line.question}: ${line.answer}`)
    .join("\n");
}

export type SendResult = { kind: "sent" } | { kind: "failed"; notice: string };

export async function sendAnswers(
  sessionId: string,
  groups: QuestionGroup[],
  answers: Answers,
  request: (method: string, path: string, body?: unknown) => Promise<unknown>,
): Promise<SendResult> {
  const text = answerMessage(groups, answers);
  if (text === null)
    return { kind: "failed", notice: `Missing an answer: ${missingQuestions(groups, answers).join("; ")}` };
  try {
    await request("POST", "/api/chat", { sessionId, text });
    return { kind: "sent" };
  } catch (e) {
    return { kind: "failed", notice: `Answers not sent: ${e instanceof Error ? e.message : String(e)}` };
  }
}

/** A message's text without its questions blocks, matched as the heart matches them. */
export function stripQuestionsBlocks(text: string): string {
  return text.replace(/```boros-questions\s*\n[\s\S]*?\n```/g, "");
}
