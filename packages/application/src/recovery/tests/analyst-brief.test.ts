import { describe, expect, it } from "vitest";
import {
  FRAME_TOLD_TO_ANALYST,
  HOW_TO_ANSWER_TOLD_TO_ANALYST,
  ROUNDS_TITLE_TOLD_TO_ANALYST,
  WORK_IN_FOLDER_TOLD_TO_ANALYST,
} from "../../testing/analyst-told.ts";
import { type AnalystBriefInput, analystBriefOf } from "../analyst-brief.ts";

const asked: AnalystBriefInput = {
  intent: "Let readers search the catalogue by author.",
  step: 1,
  spentMicroUsd: 82_570_000,
  forecast: { costMicroUsd: 61_204_000, basis: "like_streams", streams: 7 },
  work: {
    plan: [
      { title: "Add the model", instructions: "Create the book model." },
      { title: "Add the search endpoint", instructions: "Expose GET /books?author= with a test." },
      { title: "Add the page", instructions: "Show the books." },
    ],
    isStepStarted: true,
    isWorkInFolder: true,
    repairedFor: undefined,
    refusal: undefined,
    rounds: [{ title: "A run of step 1", lines: ["It ended.", "Every check passed."] }],
  },
};

const NOTHING = { steps: [], findings: [], checks: [] };
const MOVED = {
  steps: [{ step: 0, title: "Add the model" }],
  findings: [
    { path: "src/books.ts", problem: "The author is compared by case." },
    { path: "src/page.ts", problem: "The page shows one book." },
  ],
  checks: ["types", "tests"],
};

const NOTHING_MOVED_TOLD =
  "Nothing moved since the last answer of an analyst that was taken, or since the work was planned when there was none: no step was done, no finding of a review was closed, and no check that refused the work passes now.";

const BEFORE_THE_ANSWER = [
  FRAME_TOLD_TO_ANALYST,
  "The goal of the whole work:\nLet readers search the catalogue by author.",
  "The plan, with what each step asks:",
  "1. Add the model (done and committed)\nCreate the book model.",
  "2. Add the search endpoint (under way)\nExpose GET /books?author= with a test.",
  "3. Add the page (not started)\nShow the books.",
  ROUNDS_TITLE_TOLD_TO_ANALYST,
  "1. A run of step 1\nIt ended.\nEvery check passed.",
  "The work is at step 2 of 3. What is left: steps 2 to 3 of the plan.",
  "No refusal of a check and no finding of a review stands against the work.",
  WORK_IN_FOLDER_TOLD_TO_ANALYST,
  "The work has spent $82.57. Its forecast was $61.20.",
];

describe("what an analyst is told", () => {
  it("is the request, the plan, the rounds, what is left, the spending, the forecast, what moved by name and how to answer, and nothing else", () => {
    const told = [
      "What moved since the last answer of an analyst that was taken, or since the work was planned when there was none:",
      "Steps that were done and committed:",
      "- Step 1: Add the model",
      "Findings of a review that a later review closed:",
      "- src/books.ts: The author is compared by case.",
      "- src/page.ts: The page shows one book.",
      "Checks that refused the work and pass now:",
      "- types",
      "- tests",
    ].join("\n");
    expect(analystBriefOf({ ...asked, moved: MOVED })).toBe(
      [...BEFORE_THE_ANSWER, told, ...HOW_TO_ANSWER_TOLD_TO_ANALYST].join("\n\n"),
    );
  });

  it("says of which kind nothing moved, when something of another did", () => {
    const told = [
      "What moved since the last answer of an analyst that was taken, or since the work was planned when there was none:",
      "Steps that were done and committed: none.",
      "Findings of a review that a later review closed: none.",
      "Checks that refused the work and pass now:",
      "- tests",
    ].join("\n");
    expect(analystBriefOf({ ...asked, moved: { ...NOTHING, checks: ["tests"] } })).toBe(
      [...BEFORE_THE_ANSWER, told, ...HOW_TO_ANSWER_TOLD_TO_ANALYST].join("\n\n"),
    );
  });

  it("is that nothing moved, when nothing did, and offers no go on", () => {
    const told = `${NOTHING_MOVED_TOLD} So the work may not go on as it is planned.`;
    expect(analystBriefOf({ ...asked, moved: NOTHING })).toBe(
      [
        ...BEFORE_THE_ANSWER,
        told,
        "Answer `replan` or `end`.",
        ...HOW_TO_ANSWER_TOLD_TO_ANALYST.slice(2),
      ].join("\n\n"),
    );
  });

  it("is also, after a run that its owner ordered, that an analyst ended the work and its owner had it go on, with every answer offered, whether something moved or not", () => {
    const ordered = "An analyst ended this work before, and its owner had it go on since.";
    const afterRun = { ...asked, afterOrderedRun: true } as const;
    expect(analystBriefOf({ ...afterRun, moved: NOTHING })).toBe(
      [...BEFORE_THE_ANSWER, ordered, NOTHING_MOVED_TOLD, ...HOW_TO_ANSWER_TOLD_TO_ANALYST].join("\n\n"),
    );
    const moved = { ...NOTHING, checks: ["tests"] };
    expect(analystBriefOf({ ...afterRun, moved })).toBe(
      analystBriefOf({ ...asked, moved }).replace("What moved since", `${ordered}\n\nWhat moved since`),
    );
  });

  it("holds the latest twenty of a kind, and how many are older", () => {
    const checksUpTo = (count: number) => Array.from({ length: count }, (_, place) => `check-${place + 1}`);
    const briefWith = (count: number) =>
      analystBriefOf({ ...asked, moved: { ...NOTHING, checks: checksUpTo(count) } });
    const listed = (names: string[]) => names.map((name) => `- ${name}`).join("\n");
    const kind = "Checks that refused the work and pass now:";
    expect(briefWith(20)).toContain(`${kind}\n${listed(checksUpTo(20))}\n\nAnswer`);
    const latest = listed(checksUpTo(22).slice(2));
    expect(briefWith(22)).toContain(`${kind}\n${latest}\n2 older than these are not shown.\n\nAnswer`);
  });

  it("says nothing of what moved, and offers every answer, for an ask that was recorded without it", () => {
    expect(analystBriefOf(asked)).toBe([...BEFORE_THE_ANSWER, ...HOW_TO_ANSWER_TOLD_TO_ANALYST].join("\n\n"));
  });

  it("is also why its last answer was refused, when it was", () => {
    const refused = "The new forecast of $80.00 is not above the $82.57 that the stream spent.";
    const told = `You were asked before, and gave no answer that could be used: ${refused}`;
    expect(analystBriefOf({ ...asked, refused })).toBe(
      [...BEFORE_THE_ANSWER, told, ...HOW_TO_ANSWER_TOLD_TO_ANALYST].join("\n\n"),
    );
    expect(analystBriefOf({ ...asked, moved: NOTHING, refused })).toContain(
      `So the work may not go on as it is planned.\n\n${told}\n\nAnswer \`replan\` or \`end\`.`,
    );
  });
});
