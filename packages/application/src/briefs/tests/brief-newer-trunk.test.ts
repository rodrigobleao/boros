import type { Finding } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { MarkLeft } from "../../ports.ts";
import { GateSpecSchema } from "../../project/project.ts";
import { type BriefInput, briefOf } from "../brief.ts";

const finding: Finding = {
  path: "docs/routes.md",
  problem: "The table does not name the route of refunds.",
  evidence: "main holds src/routes/refunds.ts.",
  needsCurrentTrunk: true,
};
const answering: BriefInput = {
  intent: "Let readers ask for a refund.",
  step: 0,
  steps: 1,
  title: "Add the route",
  instructions: "Expose POST /refunds.",
  gates: [],
  guidance: "Leave your changes uncommitted.\n",
  continues: {
    interrupted: false,
    feedback: { kind: "review_rejected", findings: [finding] },
    session: "s-1",
  },
};
const marks: MarkLeft[] = [
  { path: "src/prices.ts", line: 3, text: "<<<<<<< HEAD" },
  { path: "src/prices.ts", line: 7, text: ">>>>>>> 1a2b3c" },
  { path: "README.md", line: 12, text: "<<<<<<< HEAD" },
];

const FOUND = [
  "1. docs/routes.md: The table does not name the route of refunds.",
  "   What shows it: main holds src/routes/refunds.ts.",
  "Fix each one, in every place where the same mistake appears and not only where it was shown, or say in your report why it is not a problem.",
];
const MOVED = "The trunk took other work since, and the repair of a problem above needs what it holds now.";
const REPORT = "\n\nEnd with your report: whether the step is done";

function toldAfterTheFindings(input: BriefInput): string[] {
  const { opening, followUp = "" } = briefOf(input);
  const toNewAgent =
    "The work of this step passed the checks on an older trunk. A review of it found these problems:";
  const toSameAgent = "A review of your work found these problems:";
  return [opening.slice(opening.indexOf(toNewAgent)), followUp].map((told, index) => {
    const start = [index === 0 ? toNewAgent : toSameAgent, ...FOUND, ""].join("\n");
    expect(told.startsWith(start)).toBe(true);
    return told.slice(start.length, told.indexOf(REPORT));
  });
}

describe("the brief of a run whose refused work was put on a newer trunk", () => {
  it("says so after the findings, word for word, to a new agent and to the one that did the work", () => {
    const told = [MOVED, "The work is in this folder, put on top of the trunk as it is now."].join("\n");
    expect(toldAfterTheFindings({ ...answering, onNewerTrunk: { marksLeft: [] } })).toEqual([told, told]);
  });

  it("says what to do with a clash in the words of any clash, and names each line that holds a mark", () => {
    const { followUp: ofClash = "" } = briefOf({
      ...answering,
      continues: { interrupted: false, feedback: { kind: "conflict" } },
    });
    const wordsOfAnyClash = ofClash.slice(ofClash.indexOf("\n") + 1, ofClash.indexOf(REPORT));
    const told = [
      MOVED,
      wordsOfAnyClash,
      "These lines hold such a mark, and those files may hold more of them than are listed:",
      "src/prices.ts, line 3: <<<<<<< HEAD",
      "src/prices.ts, line 7: >>>>>>> 1a2b3c",
      "README.md, line 12: <<<<<<< HEAD",
    ].join("\n");

    expect(wordsOfAnyClash).toContain("between lines that start with <<<<<<<, ======= and >>>>>>>");
    expect(toldAfterTheFindings({ ...answering, onNewerTrunk: { marksLeft: marks } })).toEqual([told, told]);
  });

  it.each([
    ["a clash left marks", marks, "README.md, line 12: <<<<<<< HEAD"],
    [
      "no mark is left, since such a file clashes without one",
      [],
      "The work is in this folder, put on top of the trunk as it is now.",
    ],
  ])("says what became of the files that a program makes when %s", (_when, marksLeft, before) => {
    const input: BriefInput = {
      ...answering,
      generated: ["pnpm-lock.yaml"],
      setup: [GateSpecSchema.parse({ name: "install", command: ["pnpm", "install"] })],
      onNewerTrunk: { marksLeft },
    };
    const made = [
      before,
      "These files are made by a program: `pnpm-lock.yaml`. Where this work and the trunk both changed one of them, it was taken as the trunk has it, with no marks to settle.",
      "It is made again by running the command that makes it, one of these:",
      "- install: `pnpm install`",
      "Run that command if your step changed the dependencies.",
    ].join("\n");
    for (const told of toldAfterTheFindings(input)) expect(told.endsWith(`\n${made}`)).toBe(true);
  });

  it("says to make those files again by their command when the project has no setup to name", () => {
    const told = [
      MOVED,
      "The work is in this folder, put on top of the trunk as it is now.",
      "These files are made by a program: `pnpm-lock.yaml`. Where this work and the trunk both changed one of them, it was taken as the trunk has it, with no marks to settle.",
      "It is made again by running the command that makes it.",
      "Run that command if your step changed the dependencies.",
    ].join("\n");
    const input = { ...answering, generated: ["pnpm-lock.yaml"], onNewerTrunk: { marksLeft: [] } };
    expect(toldAfterTheFindings(input)).toEqual([told, told]);
  });
});
