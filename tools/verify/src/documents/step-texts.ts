import type { Finding } from "../finding.ts";
import type { TextOfFile } from "../shared/doc-paths.ts";

export const FOLDER_OF_THE_STEP_TEXTS = "packages/cli/skills/";

const ENDING_OF_A_STEP_TEXT = ".md";
const FOLDER_SEPARATOR = "/";
const NAME_OF_THE_INTERVIEW_TEXT = "interview.md";
const GUIDE_TO_AGENT_TEXTS = ".claude/skills/agent-texts/SKILL.md";

// why: issue #1973: a brief joins a step text whole on every run, so each sentence is paid for again; held by "refuses a step text one character over its limit"
export const MAX_STEP_TEXT_CHARS = 1_800;

// why: docs/design/interview.md gives the text of an interview a row of its own, as it is read once for a command; held by "holds the text of an interview to a limit of its own"
export const MAX_INTERVIEW_TEXT_CHARS = 3_000;

const WORD_OF_EMPHASIS = /\b(?:MUST|NEVER|ALWAYS|IMPORTANT|CRITICAL)\b/g;

export function isStepText(path: string): boolean {
  const name = path.slice(FOLDER_OF_THE_STEP_TEXTS.length);
  return (
    path.startsWith(FOLDER_OF_THE_STEP_TEXTS) &&
    name.endsWith(ENDING_OF_A_STEP_TEXT) &&
    !name.includes(FOLDER_SEPARATOR)
  );
}

function limitOfStepText(path: string): number {
  return path === `${FOLDER_OF_THE_STEP_TEXTS}${NAME_OF_THE_INTERVIEW_TEXT}`
    ? MAX_INTERVIEW_TEXT_CHARS
    : MAX_STEP_TEXT_CHARS;
}

function lengthFindings(stepText: TextOfFile): Finding[] {
  const limit = limitOfStepText(stepText.path);
  const length = stepText.text.trim().length;
  if (length <= limit) return [];
  return [
    {
      rule: "boros/step-text",
      where: stepText.path,
      problem: `It has ${length} characters as a brief joins it, trimmed, and a step text has at most ${limit}: every run pays for each sentence of it.`,
      fix: `Cut it to ${limit} characters: say each thing once, and move a rule of one repository to its guide or to a check.`,
    },
  ];
}

function emphasisFindings(stepText: TextOfFile): Finding[] {
  return stepText.text.split("\n").flatMap((line, index) =>
    [...line.matchAll(WORD_OF_EMPHASIS)].map((match) => ({
      rule: "boros/step-text",
      where: `${stepText.path}:${index + 1}`,
      problem: `It says "${match[0]}", a word of emphasis written in capitals, and a step text says what to do and why in plain sentences.`,
      fix: `Write the sentence without "${match[0]}" in capitals, as ${GUIDE_TO_AGENT_TEXTS} asks: the target first, and the reason.`,
    })),
  );
}

export function stepTextFindings(stepTexts: readonly TextOfFile[]): Finding[] {
  return stepTexts.flatMap((stepText) => [...lengthFindings(stepText), ...emphasisFindings(stepText)]);
}
