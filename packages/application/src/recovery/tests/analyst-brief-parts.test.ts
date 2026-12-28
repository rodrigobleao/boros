import type { Plan } from "@boros/kernel";
import { filled } from "@boros/kernel/testing";
import { describe, expect, it } from "vitest";
import { ROUNDS_TITLE_TOLD_TO_ANALYST, WORK_IN_FOLDER_TOLD_TO_ANALYST } from "../../testing/analyst-told.ts";
import {
  type AnalystBriefInput,
  analystBriefOf,
  MAX_OTHER_STEP_CHARS,
  MAX_ROUND_CHARS,
  MAX_ROUNDS_CHARS,
  MAX_STEP_AT_WORK_CHARS,
} from "../analyst-brief.ts";
import type { AnalyzedWork, WhyRepaired } from "../analyzed-work.ts";

const plan: Plan = [
  { title: "Add the model", instructions: "Create the book model." },
  { title: "Add the endpoint", instructions: "Expose the books." },
  { title: "Add the page", instructions: "Show the books." },
];

const work: AnalyzedWork = {
  plan,
  isStepStarted: true,
  isWorkInFolder: false,
  repairedFor: undefined,
  refusal: undefined,
  rounds: [],
};

function briefOfWork(changed: Partial<AnalyzedWork>, step = 1): string {
  const input: AnalystBriefInput = {
    intent: "Sell books",
    step,
    spentMicroUsd: 2,
    forecast: { costMicroUsd: 1, basis: "policy", streams: 0 },
    work: { ...work, ...changed },
  };
  return analystBriefOf(input);
}

function listTitlesWithState(brief: string): string[] {
  return brief.split("\n").filter((line) => /^\d+\. Add .*\)$/.test(line));
}

describe("the plan that an analyst is told", () => {
  it.each([
    [0, true, ["under way", "not started", "not started"], "step 1 of 3. What is left: steps 1 to 3 of"],
    [
      1,
      true,
      ["done and committed", "under way", "not started"],
      "step 2 of 3. What is left: steps 2 to 3 of",
    ],
    [
      2,
      true,
      ["done and committed", "done and committed", "under way"],
      "step 3 of 3. What is left: step 3 of",
    ],
    [0, false, ["not started", "not started", "not started"], "step 1 of 3. What is left: steps 1 to 3 of"],
    [
      2,
      false,
      ["done and committed", "done and committed", "not started"],
      "step 3 of 3. What is left: step 3 of",
    ],
  ])(
    "says of each step what it is, with the work at step %i and its first run started: %s",
    (step, isStepStarted, states, left) => {
      const brief = briefOfWork({ isStepStarted }, step);
      const [first, second, third] = states;
      expect(listTitlesWithState(brief)).toEqual([
        `1. Add the model (${first})`,
        `2. Add the endpoint (${second})`,
        `3. Add the page (${third})`,
      ]);
      expect(brief).toContain(`\n\nThe work is at ${left} the plan.\n\nNo refusal of a check`);
    },
  );

  it("shows more of what the step at work asks than of what the others ask, and marks what is cut", () => {
    const asksOf = (chars: number) =>
      plan.map(({ title }, index) => ({ title, instructions: filled(`Do part ${index}.`, chars) }));
    const shown = (chars: number) =>
      briefOfWork({ plan: asksOf(chars) })
        .split("\n")
        .filter((line) => line.startsWith("Do part"))
        .map((line) => [line.length, line.endsWith("x [cut]")]);
    expect(shown(MAX_OTHER_STEP_CHARS)).toEqual([
      [1_000, false],
      [1_000, false],
      [1_000, false],
    ]);
    expect(shown(MAX_STEP_AT_WORK_CHARS)).toEqual([
      [1_000, true],
      [12_000, false],
      [1_000, true],
    ]);
    expect(shown(MAX_STEP_AT_WORK_CHARS + 1)[1]).toEqual([12_000, true]);
  });
});

const finding = { path: "src/a.ts", line: 3, problem: "The price is lost.", evidence: "Line 3 drops it." };
const refusal = { gate: "tests", detail: "expected 2, got 3" };
const REFUSAL_TOLD =
  "What still stands against the work is the last refusal of a check. The check tests refused the work. The end of what it printed:\nexpected 2, got 3";
const REPAIR_TOLD =
  "Every step is done and committed. What is left is the repair of the committed change. It is repaired because";

const REASONS_TO_REPAIR: readonly (readonly [WhyRepaired, string])[] = [
  [
    { kind: "review_rejected", findings: [finding] },
    "a review of the whole change found these problems, which are still open:\n1. src/a.ts:3: The price is lost.\n   What shows it: Line 3 drops it.",
  ],
  [{ kind: "conflict" }, "the trunk took other work that changed the same lines."],
  [
    { kind: "broken_after_rebase", ...refusal },
    "the trunk moved under it. The work of this request was done, checked and read. Then the trunk took other work and moved under it, and the work was put on top of the trunk as it is now, with no clash of lines. There the check tests refused it. The end of what the check printed:\nexpected 2, got 3",
  ],
  [
    { kind: "change_refused", ...refusal },
    "a check refused it as a whole. Every step of this request was done and committed. Then the checks at the project's remote judged the whole change, and the check tests refused it. The end of what the check printed:\nexpected 2, got 3",
  ],
];

describe("what is left, as an analyst is told it", () => {
  it.each(REASONS_TO_REPAIR)(
    "is the repair of the committed change and why, with every step done: %o",
    (repairedFor, why) => {
      const brief = briefOfWork({ repairedFor }, 2);
      expect(listTitlesWithState(brief)).toEqual([
        "1. Add the model (done and committed)",
        "2. Add the endpoint (done and committed)",
        "3. Add the page (done and committed)",
      ]);
      expect(brief).toContain(`\n\n${REPAIR_TOLD} ${why}\n\nThe work has spent`);
      expect(briefOfWork({ repairedFor, refusal }, 2)).toContain(`${why}\n\n${REFUSAL_TOLD}\n\nThe work has`);
    },
  );

  it("holds the last refusal of a check, and says that the work is in the folder only when it is", () => {
    const left = "What is left: steps 2 to 3 of the plan.";
    expect(briefOfWork({ refusal })).toContain(`${left}\n\n${REFUSAL_TOLD}\n\nThe work has spent`);
    expect(briefOfWork({ refusal, isWorkInFolder: true })).toContain(
      `${left}\n\n${REFUSAL_TOLD}\n\n${WORK_IN_FOLDER_TOLD_TO_ANALYST}\n\nThe work has spent`,
    );
  });
});

function roundOfLength(chars: number, place: number) {
  const numbered = `${place}. `.length;
  return { title: filled(`Round ${place} `, chars - numbered), lines: [] };
}

function listRoundsOfLengths(...lengths: number[]) {
  return { rounds: lengths.map((chars, index) => roundOfLength(chars, index + 1)) };
}

describe("the rounds that an analyst is told", () => {
  it("are none before the first run", () => {
    expect(briefOfWork({})).toContain("\n\nNo run of the work was started yet.\n\nThe work is at step 2");
  });

  it("are all told up to the room there is, and past it the oldest are left out and counted", () => {
    const longest = Array.from({ length: MAX_ROUNDS_CHARS / MAX_ROUND_CHARS }, () => MAX_ROUND_CHARS);
    expect(longest).toHaveLength(4);
    const whole = briefOfWork(listRoundsOfLengths(...longest));
    expect(whole).toContain(`${ROUNDS_TITLE_TOLD_TO_ANALYST}\n\n1. Round 1 x`);
    expect(whole).not.toMatch(/left out|\[cut\]/);

    const oneOver = briefOfWork(listRoundsOfLengths(20, ...longest));
    expect(oneOver).toContain(
      `${ROUNDS_TITLE_TOLD_TO_ANALYST}\n\n1 older round left out, for the newest to fit.\n\n2. Round 2 x`,
    );
    expect(oneOver).not.toContain("Round 1 ");
    expect(oneOver).toContain("\n\n5. Round 5 x");

    const twoOver = briefOfWork(listRoundsOfLengths(20, 21, ...longest));
    expect(twoOver).toContain("\n\n2 older rounds left out, for the newest to fit.\n\n3. Round 3 x");
  });

  it("holds the newest round also when it is longer than a round may be", () => {
    const brief = briefOfWork(listRoundsOfLengths(20, MAX_ROUNDS_CHARS + 1));
    const [newest = ""] = brief.split("\n\n").filter((part) => part.startsWith("2. Round 2 "));
    expect(newest).toHaveLength(MAX_ROUND_CHARS);
    expect(newest.endsWith("x [cut]")).toBe(true);
    expect(brief).toContain("\n\n1. Round 1 ");
  });
});
