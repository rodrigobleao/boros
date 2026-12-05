import type { InterviewQuestion, QuestionGroup } from "@boros/shared";

/*
 * The step-by-step form for a head's interview questions (ADR 0021): it asks the questions one by one, group after
 * group, with each recommended option already chosen; one review at the end sends everything as an ordinary chat
 * message.
 */

/** What the form reads from a questions group. */
export type FormGroup = Pick<QuestionGroup, "title" | "questions">;

export type Step =
  /** `number` counts questions across groups, from 1. */
  { kind: "question"; group: FormGroup; question: InterviewQuestion; number: number } | { kind: "review" };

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

export function stepsOf(groups: FormGroup[]): Step[] {
  const steps: Step[] = [];
  let number = 0;
  for (const group of groups)
    for (const question of group.questions)
      steps.push({ kind: "question", group, question, number: ++number });
  steps.push({ kind: "review" });
  return steps;
}

/** The form on its first question, every question answered with its recommended option. */
export function startForm(groups: FormGroup[]): FormState {
  const answers = Object.fromEntries(
    groups.flatMap((g) => g.questions).map((q) => [q.id, { option: q.recommended }]),
  );
  return { step: 0, answers };
}

export function currentStep(groups: FormGroup[], state: FormState): Step {
  return stepsOf(groups)[state.step] ?? { kind: "review" };
}

export function goNext(groups: FormGroup[], state: FormState): FormState {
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

export function reviewLines(groups: FormGroup[], answers: Answers): ReviewLine[] {
  return groups
    .flatMap((g) => g.questions)
    .map((q, i) => ({
      id: q.id,
      question: `${i + 1}. ${oneLine(q.text)}`,
      answer: answerText(q, answers[q.id]),
    }));
}

export function missingQuestions(groups: FormGroup[], answers: Answers): string[] {
  return reviewLines(groups, answers)
    .filter((line) => line.answer === null)
    .map((line) => line.question);
}

/** The user message that answers the questions, one line each; null while an answer is missing. */
export function answerMessage(groups: FormGroup[], answers: Answers): string | null {
  if (missingQuestions(groups, answers).length > 0) return null;
  return reviewLines(groups, answers)
    .map((line) => `${line.question}: ${line.answer}`)
    .join("\n");
}

export type SendResult = { kind: "sent" } | { kind: "failed"; notice: string };

export async function sendAnswers(
  sessionId: string,
  groups: FormGroup[],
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
