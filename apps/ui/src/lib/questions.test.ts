import { ALL_RECOMMENDED, type QuestionGroup } from "@boros/shared";
import { describe, expect, it, vi } from "vitest";
import {
  answerMessage,
  chooseCombination,
  chooseOption,
  currentStep,
  type FormState,
  goBack,
  goNext,
  missingQuestions,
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

const storage: QuestionGroup = {
  title: "Storage",
  questions: [question("db", "Which database?"), question("cache", "Which cache?", 1)],
  combinations: [
    { name: ALL_RECOMMENDED, answers: { db: 0, cache: 1 } },
    { name: "Only db", answers: { db: 1 } },
  ],
};
const ui: QuestionGroup = {
  title: "UI",
  questions: [question("theme", "Which theme?")],
  combinations: [{ name: ALL_RECOMMENDED, answers: { theme: 0 } }],
};

const one = [storage];
const two = [storage, ui];
const kinds = (groups: QuestionGroup[]) => stepsOf(groups).map((s) => s.kind);
const complete = () => chooseCombination(one, startForm(), 0, 0);

describe("question steps", () => {
  it("goes from the combinations through each question to the review", () => {
    expect(kinds(one)).toEqual(["combinations", "question", "question", "review"]);
  });

  it("gives every group its own combinations step and numbers questions across groups", () => {
    expect(kinds(two)).toEqual([
      "combinations",
      "question",
      "question",
      "combinations",
      "question",
      "review",
    ]);
    expect(stepsOf(two).flatMap((s) => (s.kind === "question" ? [s.number] : []))).toEqual([1, 2, 3]);
  });

  it("starts on the combinations, 'All recommended' first", () => {
    const step = currentStep(one, startForm());
    expect(step.kind === "combinations" && step.group.combinations[0]?.name).toBe(ALL_RECOMMENDED);
  });

  it("moves forward with Next and back with Back", () => {
    const next = goNext(one, goNext(one, startForm()));
    expect(next.step).toBe(2);
    expect(goBack(next).step).toBe(1);
  });

  it("stays on the first step on Back", () => {
    expect(goBack(startForm()).step).toBe(0);
  });

  it("stays on the review on Next", () => {
    expect(goNext(one, complete()).step).toBe(3);
  });
});

describe("combinations", () => {
  it("fills every answer and jumps to the review", () => {
    const state = complete();
    expect(state.answers).toEqual({ db: { option: 0 }, cache: { option: 1 } });
    expect(currentStep(one, state).kind).toBe("review");
  });

  it("fills a question a combination does not cover with its recommended option", () => {
    expect(chooseCombination(one, startForm(), 0, 1).answers).toEqual({
      db: { option: 1 },
      cache: { option: 1 },
    });
  });

  it("keeps the user's answer to a question a combination does not cover", () => {
    const typed = writeOther(startForm(), "cache", "none");
    expect(chooseCombination(one, typed, 0, 1).answers.cache).toEqual({ other: "none" });
  });

  it("goes on to the next group that still has an unanswered question", () => {
    const state = chooseCombination(two, startForm(), 0, 0);
    const step = currentStep(two, state);
    expect(step.kind === "combinations" && step.group.title).toBe("UI");
  });

  it("jumps to the review once the last unanswered group is filled", () => {
    const state = chooseCombination(two, chooseCombination(two, startForm(), 0, 0), 1, 0);
    expect(currentStep(two, state).kind).toBe("review");
  });
});

describe("answers", () => {
  it("replaces a chosen option with free text", () => {
    const state = writeOther(chooseOption(startForm(), "db", 1), "db", "DuckDB");
    expect(state.answers.db).toEqual({ other: "DuckDB" });
  });

  it("names every question without an answer", () => {
    const state = chooseOption(startForm(), "db", 0);
    expect(missingQuestions(one, state.answers)).toEqual(["2. Which cache?"]);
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
    const { request, result } = send(startForm());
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
