import type { StepFailure } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { MarkLeft } from "../../ports.ts";
import { GateSpecSchema } from "../../project/project.ts";
import { twoSteps } from "../../testing/requests.ts";
import { type BriefInput, briefOf } from "../brief.ts";

const REFUSAL = { gate: "verify", detail: "src/prices.ts:3: 1 failed", writtenBySteps: [0] };
const changeRefused: StepFailure = { kind: "change_refused", ...REFUSAL };
const brokenOnTop: StepFailure = { kind: "broken_after_rebase", ...REFUSAL };

const answering = (feedback: StepFailure): BriefInput => ({
  intent: "Let readers ask for a refund.",
  step: 1,
  steps: 2,
  title: "Add the endpoint",
  instructions: "Expose the books.",
  gates: [],
  guidance: "Leave your changes uncommitted.\n",
  continues: { interrupted: false, feedback, session: "s-1" },
  refusedWhole: { trunk: "main", plan: twoSteps },
  onNewerTrunk: { marksLeft: [] },
});
const marksLeft: MarkLeft[] = [
  { path: "src/prices.ts", line: 3, text: "<<<<<<< HEAD" },
  { path: "src/prices.ts", line: 7, text: ">>>>>>> 1a2b3c" },
];

const REFUSED_WHOLE =
  "Every step of this request was done and committed. Then the checks at the project's remote judged the whole change, and the check verify refused it. The end of what the check printed:\nsrc/prices.ts:3: 1 failed\n";
const REFUSED_ON_TOP =
  "The work of this request was done, checked and read. Then the trunk took other work and moved under it, and the work was put on top of the trunk as it was then, with no clash of lines. There the check verify refused it. The end of what the check printed:\nsrc/prices.ts:3: 1 failed\n";
const STEPS_NO_COMMIT_HOLDS = [
  "The steps of the whole change, each one done:",
  "1. Add the model",
  "2. Add the endpoint",
  "No commit holds the work of these steps now. See it with: git diff HEAD",
  "That leaves out the files they added, which this names: git status --untracked-files=all",
  "The refusal names lines of the change. These steps wrote them, or changed the files they are in:",
  "1. Add the model",
  "You may mend the work of any step, and not only of the last one.",
  "",
].join("\n");
const MEND_WHOLE =
  "The work of every step is in this folder. Start from it and make the checks pass, whichever step the refused lines are of.";
const MEND_ON_TOP =
  "It is in this folder, on top of the trunk. Make the work pass the checks on top of the trunk as it is now, and keep what the trunk did.";
const MOVED = "The trunk took other work since, and what the check refused may come from what it holds now.";
const PUT_ON_THE_TRUNK = "The work is in this folder, put on top of the trunk as it is now.";
const SETTLE = [
  "Where both changed the same lines, the file holds both versions, between lines that start with <<<<<<<, ======= and >>>>>>>.",
  "Make each of those files right: keep what the trunk did and what this request asks for, and leave none of those lines behind. Then make the checks pass.",
  "These lines hold such a mark, and those files may hold more of them than are listed:",
  "src/prices.ts, line 3: <<<<<<< HEAD",
  "src/prices.ts, line 7: >>>>>>> 1a2b3c",
].join("\n");
const MADE_BY_A_PROGRAM = [
  "These files are made by a program: `pnpm-lock.yaml`. Where this work and the trunk both changed one of them, it was taken as the trunk has it, with no marks to settle.",
  "It is made again by running the command that makes it, one of these:",
  "- install: `pnpm install`",
  "Run that command if your step changed the dependencies.",
].join("\n");

function expectBothAreTold(input: BriefInput, told: string): void {
  const { opening, followUp } = briefOf(input);
  const whole = `${told}\n\nEnd with your report: whether the step is done`;
  expect(opening).toContain(`Leave your changes uncommitted.\n\n${whole}`);
  expect(followUp?.startsWith(whole)).toBe(true);
}

describe.each([
  {
    what: "a whole change that a check at the remote refused",
    input: answering(changeRefused),
    refused: `${REFUSED_WHOLE}${STEPS_NO_COMMIT_HOLDS}${MEND_WHOLE}`,
    placed: `\n${MOVED}\n${PUT_ON_THE_TRUNK}`,
    clashed: `\n${MOVED}\n${PUT_ON_THE_TRUNK} ${SETTLE}`,
  },
  {
    what: "work that was refused on top of a trunk that moved once more since",
    input: answering(brokenOnTop),
    refused: `${REFUSED_ON_TOP}${STEPS_NO_COMMIT_HOLDS}${MEND_ON_TOP}`,
    placed: "",
    clashed: `\n${SETTLE}`,
  },
])("the brief of $what, put on the newer trunk", ({ input, refused, placed, clashed }) => {
  it("says word for word where the work is, to a new agent and to the one that did it", () => {
    expectBothAreTold(input, `${refused}${placed}`);
  });

  it("says what to do with a clash, and names each line that holds a mark", () => {
    expectBothAreTold({ ...input, onNewerTrunk: { marksLeft } }, `${refused}${clashed}`);
  });

  it("says what became of the files that a program makes, with a clash or without", () => {
    const setup = [GateSpecSchema.parse({ name: "install", command: ["pnpm", "install"] })];
    const making = { ...input, generated: ["pnpm-lock.yaml"], setup };
    expectBothAreTold(making, `${refused}${placed}\n${MADE_BY_A_PROGRAM}`);
    expectBothAreTold(
      { ...making, onNewerTrunk: { marksLeft } },
      `${refused}${clashed}\n${MADE_BY_A_PROGRAM}`,
    );
  });
});

describe("the brief of a refused change whose steps were one commit", () => {
  it("names no step behind the lines, whatever an older log says of them, and shows how to see the commit", () => {
    const { onNewerTrunk: _, ...where } = answering(changeRefused);
    const refusedWhole = { trunk: "main", plan: twoSteps, isOneCommit: true };
    const told = [
      "The steps of the whole change, each one done and committed:",
      "1. Add the model",
      "2. Add the endpoint",
      "See the work of all of them with: git diff main...HEAD",
      "The work of these steps was one commit when the check judged it, so boros cannot tell which of them wrote the lines that the refusal names.",
      "You may mend the work of any step, and not only of the last one.",
    ].join("\n");
    expectBothAreTold({ ...where, refusedWhole }, `${REFUSED_WHOLE}${told}\n${MEND_WHOLE}`);
  });
});
