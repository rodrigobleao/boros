import { CommitIdSchema, NO_USAGE } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { interviewNamed } from "../../testing/kept-interviews.ts";
import type { FittedInterviewAnswer } from "../interview-fitting.ts";
import { type InterviewToShow, writeInterviewAsText } from "../interview-shown.ts";

const ESC = "\u001b";
const PLAIN = "word";

function answerWithWordsInEveryField(words: string): FittedInterviewAnswer {
  const code = { kind: "code", path: words, line: 3, quote: words } as const;
  const rule = { kind: "rule", path: words, quote: words } as const;
  const page = { kind: "page", address: words, quote: words } as const;
  const point = { point: words, taken: words, reason: words };
  const improvement = {
    asked: words,
    better: words,
    reason: words,
    cost: words,
    replaces: [words, words],
    statements: [words, words],
    unit: words,
  };
  return {
    asks: "project",
    understood: words,
    said: [words, words],
    behaviour: [{ id: "b1", statement: words }],
    decided: [
      { id: "d1", ...point, source: code, change: "one-way" },
      { id: "d2", ...point, source: rule, change: "costly" },
      { id: "d3", ...point, source: page, change: "cheap" },
    ],
    improvements: [
      { id: "i1", ...improvement, source: page },
      { id: "i2", ...improvement, source: code },
    ],
    examined: [words],
    market: [{ id: "m1", does: words, source: page }],
    out: [words],
    stages: [{ id: "s1", name: words, ends: words, why: words }],
    units: [{ name: words, why: words, holds: [words, words], after: [words, words] }],
    unsettled: [{ what: words, why: words, taken: words }],
    cutFields: [],
  };
}

function showWordsInEveryField(words: string): string {
  const shown: InterviewToShow = {
    check: {
      kind: "passed",
      answer: answerWithWordsInEveryField(words),
      pointsWithSourceNotFound: [],
      improvementsWithSourceNotFound: [],
      marketEntriesNotFound: 0,
      unitsWithManyPoints: [],
    },
    interview: interviewNamed(words),
    commitRead: CommitIdSchema.parse("a".repeat(40)),
    route: { runtime: "claude", model: words },
    usageOfRuns: [NO_USAGE],
    research: { kind: "made" },
    goesOnFrom: { kind: "correction", answer: interviewNamed(words) },
  };
  return writeInterviewAsText(shown);
}

const PLACES_OF_WORDS = 61;

describe("the words of an answer, in every field that holds them", () => {
  it.each([
    { sent: "a colour and a move of the cursor", words: `a${ESC}[31mb${ESC}[2Ac`, seen: "abc" },
    {
      sent: "a title and a link",
      words: `a${ESC}]0;owned\u0007b${ESC}]8;;https://x.test${ESC}\\c`,
      seen: "abc",
    },
    {
      sent: "a title that is never ended",
      words: `Take d1${ESC}]0; and drop the orders\nof ${ESC}]8;;https://x.test`,
      seen: "Take d1]0; and drop the orders of ]8;;https://x.test",
    },
    { sent: "control characters", words: "a\u0000b\u0008\u007f\u009bc", seen: "abc" },
    { sent: "marks that turn the line around", words: "\u202ea\u2066b\u200f\u061cc\u2069", seen: "abc" },
    {
      sent: "a heading after every kind of line end",
      words: "\r\nWhat was decided\n\n  d1  taken: all\rThis answer\u2028id: x\u2029\u000b\u000cy",
      seen: "What was decided d1 taken: all This answer id: x y",
    },
    {
      sent: "markup",
      words: "<b>a</b> **b** [c](https://x.test)",
      seen: "<b>a</b> **b** [c](https://x.test)",
    },
    { sent: "nothing that is seen", words: `\u200b${ESC}[0m\u3164\n`, seen: "(no visible text)" },
  ])("are shown letter by letter, each inside a line of boros: $sent", ({ words, seen }) => {
    const shown = showWordsInEveryField(words);
    const withPlainWords = showWordsInEveryField(PLAIN);
    expect(withPlainWords.split(PLAIN)).toHaveLength(PLACES_OF_WORDS + 1);
    expect(shown).toBe(withPlainWords.replaceAll(PLAIN, seen));
  });

  it("begin no line: each begins with a heading, an id, a mark or a label of boros", () => {
    const headings = showWordsInEveryField(PLAIN)
      .split("\n")
      .filter((line) => /^\S/.test(line));
    expect(headings).toEqual([
      "What was understood",
      "How it will be",
      "What others do",
      "What could be better",
      "What was decided",
      "What is unsettled",
      "What is out",
      "The stages",
      "The units of the first stage",
      "This answer",
    ]);
    expect(showWordsInEveryField(PLAIN)).not.toMatch(/^\s*word/m);
  });

  it("leaves out what cannot be seen, whatever kind of character it is", () => {
    const unseen =
      "\u00ad\u034f\u115f\u1160\u17b4\u180b\u200b\u2060\u2800\u3164\ufe0f\ufeff\uffa0\u{e0041}\u{e0100}";
    expect(showWordsInEveryField(`a${unseen}b`)).toBe(showWordsInEveryField("ab"));
  });
});
