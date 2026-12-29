import { describe, expect, it } from "vitest";
import {
  isStepText,
  MAX_INTERVIEW_TEXT_CHARS,
  MAX_STEP_TEXT_CHARS,
  stepTextFindings,
} from "../step-texts.ts";

const PATH = "packages/cli/skills/review.md";
const INTERVIEW_PATH = "packages/cli/skills/interview.md";

function findingsOf(text: string, path = PATH) {
  return stepTextFindings([{ path, text }]);
}

describe("which files are step texts", () => {
  it.each([
    ["a text of the folder", PATH, true],
    ["the text of an interview", INTERVIEW_PATH, true],
    ["a file that is not markdown", "packages/cli/skills/review.txt", false],
    ["a text in a folder below it", "packages/cli/skills/old/review.md", false],
    ["a text of another folder", "packages/cli/src/review.md", false],
    ["a text whose path only ends the same way", "docs/packages/cli/skills/review.md", false],
  ])("%s", (_what, path, expected) => {
    expect(isStepText(path)).toBe(expected);
  });
});

describe("the length of a step text", () => {
  it("holds a step text of exactly its limit", () => {
    expect(findingsOf("a".repeat(MAX_STEP_TEXT_CHARS))).toEqual([]);
  });

  it("counts the text as a brief joins it, without the space around it", () => {
    expect(findingsOf(`\n\n${"a".repeat(MAX_STEP_TEXT_CHARS)}\n\n`)).toEqual([]);
  });

  it("refuses a step text one character over its limit", () => {
    expect(findingsOf(`${"a".repeat(MAX_STEP_TEXT_CHARS + 1)}\n`)).toEqual([
      {
        rule: "boros/step-text",
        where: PATH,
        problem:
          "It has 1801 characters as a brief joins it, trimmed, and a step text has at most 1800: every run pays for each sentence of it.",
        fix: "Cut it to 1800 characters: say each thing once, and move a rule of one repository to its guide or to a check.",
      },
    ]);
  });

  it("holds the text of an interview to a limit of its own", () => {
    expect(findingsOf("a".repeat(MAX_INTERVIEW_TEXT_CHARS), INTERVIEW_PATH)).toEqual([]);
    expect(findingsOf("a".repeat(MAX_INTERVIEW_TEXT_CHARS + 1), INTERVIEW_PATH)).toEqual([
      {
        rule: "boros/step-text",
        where: INTERVIEW_PATH,
        problem:
          "It has 3001 characters as a brief joins it, trimmed, and a step text has at most 3000: every run pays for each sentence of it.",
        fix: "Cut it to 3000 characters: say each thing once, and move a rule of one repository to its guide or to a check.",
      },
    ]);
  });

  it("gives the limit of an interview to no other text named so", () => {
    const path = "packages/cli/skills/an-interview.md";

    expect(findingsOf("a".repeat(MAX_STEP_TEXT_CHARS + 1), path)).toHaveLength(1);
  });
});

describe("the words of a step text", () => {
  it("hold a plain text", () => {
    expect(findingsOf("Read the step, then run the checks.\nSay what you did.\n")).toEqual([]);
  });

  it.each(["MUST", "NEVER", "ALWAYS", "IMPORTANT", "CRITICAL"])("refuse the word of emphasis %s", (word) => {
    expect(findingsOf(`Read the step.\nYou ${word} run the checks.\n`)).toEqual([
      {
        rule: "boros/step-text",
        where: `${PATH}:2`,
        problem: `It says "${word}", a word of emphasis written in capitals, and a step text says what to do and why in plain sentences.`,
        fix: `Write the sentence without "${word}" in capitals, as .claude/skills/agent-texts/SKILL.md asks: the target first, and the reason.`,
      },
    ]);
  });

  it("refuse each word of emphasis of a line", () => {
    const findings = findingsOf("ALWAYS read it, NEVER skip it.\n");

    expect(findings.map((finding) => finding.problem.split(",")[0])).toEqual([
      'It says "ALWAYS"',
      'It says "NEVER"',
    ]);
  });

  it.each([
    "Never skip a check that has no exception.",
    "A check is never skipped.",
    "You must name the test.",
    "An Important note, always kept, Critical or not.",
  ])("hold the same words when they are not written in capitals: %s", (text) => {
    expect(findingsOf(`${text}\n`)).toEqual([]);
  });

  it.each(["MUSTARD", "NEVERTHELESS", "ALWAYS1", "UNCRITICAL", "IMPORTANTLY"])(
    "refuse a word of emphasis only as a whole word, so that %s passes",
    (word) => {
      expect(findingsOf(`A ${word} line.\n`)).toEqual([]);
    },
  );

  it("hold both a long text and its words, each in its own finding", () => {
    const findings = findingsOf(`${"a".repeat(MAX_STEP_TEXT_CHARS)} MUST\n`);

    expect(findings.map((finding) => finding.where)).toEqual([PATH, `${PATH}:1`]);
  });
});
