import { describe, expect, it, vi } from "vitest";
import {
  answerMessage,
  chooseOption,
  currentStep,
  type FormGroup,
  type FormState,
  goBack,
  goNext,
  missingQuestions,
  reviewLines,
  sendAnswers,
  startForm,
  stepsOf,
  stripQuestionsBlocks,
  writeOther,
} from "./questions";

const question = (id: string, text: string, recommended = 0) => ({
  id,
  text,
  options: [{ label: `${id}-a` }, { label: `${id}-b` }],
  recommended,
  reason: "Simpler.",
});

const storage: FormGroup = {
  title: "Storage",
  questions: [question("db", "Which database?"), question("cache", "Which cache?", 1)],
};
const ui: FormGroup = {
  title: "UI",
  questions: [question("theme", "Which theme?")],
};

const one = [storage];
const two = [storage, ui];
const kinds = (groups: FormGroup[]) => stepsOf(groups).map((s) => s.kind);
const complete = () => startForm(one);
const nextThrough = (groups: FormGroup[]) => {
  let state = startForm(groups);
  while (currentStep(groups, state).kind !== "review") state = goNext(groups, state);
  return state;
};

describe("question steps", () => {
  it("goes through each question to the review", () => {
    expect(kinds(one)).toEqual(["question", "question", "review"]);
  });

  it("runs the groups one after another and numbers questions across them", () => {
    expect(kinds(two)).toEqual(["question", "question", "question", "review"]);
    expect(stepsOf(two).flatMap((s) => (s.kind === "question" ? [s.number] : []))).toEqual([1, 2, 3]);
  });

  it("starts on question 1", () => {
    const step = currentStep(two, startForm(two));
    expect(step.kind === "question" && step.question.id).toBe("db");
  });

  it("moves forward with Next and back with Back", () => {
    const next = goNext(one, goNext(one, startForm(one)));
    expect(next.step).toBe(2);
    expect(goBack(next).step).toBe(1);
  });

  it("stays on the first step on Back", () => {
    expect(goBack(startForm(one)).step).toBe(0);
  });

  it("stays on the review on Next", () => {
    expect(goNext(one, nextThrough(one)).step).toBe(2);
  });
});

describe("recommended answers", () => {
  it("are already chosen when the form opens, in every group", () => {
    expect(startForm(two).answers).toEqual({ db: { option: 0 }, cache: { option: 1 }, theme: { option: 0 } });
  });

  it("reach the review by tapping Next through every question", () => {
    expect(reviewLines(two, nextThrough(two).answers).map((line) => line.answer)).toEqual([
      "db-a",
      "cache-b",
      "theme-a",
    ]);
  });

  it("are replaced by another option the user picks", () => {
    expect(chooseOption(startForm(one), "db", 1).answers.db).toEqual({ option: 1 });
  });

  it("are replaced by what the user writes in Other", () => {
    expect(writeOther(startForm(one), "db", "DuckDB").answers.db).toEqual({ other: "DuckDB" });
  });
});

describe("answers", () => {
  it("replaces a chosen option with free text", () => {
    const state = writeOther(chooseOption(startForm(one), "db", 1), "db", "DuckDB");
    expect(state.answers.db).toEqual({ other: "DuckDB" });
  });

  it("names every question without an answer", () => {
    expect(missingQuestions(one, { db: { option: 0 } })).toEqual(["2. Which cache?"]);
  });

  it("counts blank free text as no answer", () => {
    const state = writeOther(complete(), "db", "   ");
    expect(missingQuestions(one, state.answers)).toEqual(["1. Which database?"]);
  });
});

describe("the answer message", () => {
  it("has one numbered line per question with the chosen label or the free text", () => {
    const state = writeOther(complete(), "cache", " Redis,\nlater ");
    expect(answerMessage(one, state.answers)).toBe("1. Which database?: db-a\n2. Which cache?: Redis, later");
  });

  it("keeps a multi-line question on one line", () => {
    const group = { ...ui, questions: [question("theme", "Which theme?\n\nPick one.")] };
    expect(answerMessage([group], { theme: { option: 1 } })).toBe("1. Which theme? Pick one.: theme-b");
  });

  it("is not built while an answer is missing", () => {
    expect(answerMessage(one, {})).toBeNull();
  });
});

describe("sending the answers", () => {
  const send = (state: FormState, request = vi.fn(async () => ({}) as unknown)) => ({
    request,
    result: sendAnswers("s-1", one, state.answers, request),
  });

  it("sends one chat message to the head's session", async () => {
    const { request, result } = send(complete());
    expect(await result).toEqual({ kind: "sent" });
    expect(request.mock.calls).toEqual([
      ["POST", "/api/chat", { sessionId: "s-1", text: "1. Which database?: db-a\n2. Which cache?: cache-b" }],
    ]);
  });

  it("sends nothing while an answer is missing", async () => {
    const { request, result } = send(writeOther(writeOther(complete(), "db", ""), "cache", ""));
    expect(await result).toEqual({
      kind: "failed",
      notice: "Missing an answer: 1. Which database?; 2. Which cache?",
    });
    expect(request).not.toHaveBeenCalled();
  });

  it("reports why the message could not be sent", async () => {
    const { result } = send(
      complete(),
      vi.fn(async () => {
        throw new Error("offline");
      }),
    );
    expect(await result).toEqual({ kind: "failed", notice: "Answers not sent: offline" });
  });
});

describe("the questions block in a message", () => {
  it("is removed from the text, keeping what surrounds it", () => {
    const text = 'Before.\n```boros-questions  \n{"groups": []}\n```\nAfter.';
    expect(stripQuestionsBlocks(text)).toBe("Before.\n\nAfter.");
  });

  it("leaves other fenced blocks", () => {
    const text = "```ts\nconst a = 1;\n```";
    expect(stripQuestionsBlocks(text)).toBe(text);
  });
});
