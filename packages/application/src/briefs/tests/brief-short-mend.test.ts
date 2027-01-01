import { type Continuation, MAX_GATE_NAME_CHARS, MAX_SUMMARY_CHARS } from "@boros/kernel";
import { filled } from "@boros/kernel/testing";
import { describe, expect, it } from "vitest";
import { BriefSchema } from "../../agent/run-contract.ts";
import { GateSpecSchema } from "../../project/project.ts";
import { briefOfShortMend } from "../brief-of-short-mend.ts";

const MOST_LINES_OF_A_SHORT_MEND = 20;
const gates = [GateSpecSchema.parse({ name: "tests", command: ["pnpm", "test"] })];
const remoteChecks = { certain: ["mutation"], everyStep: false };
const guidance = "Leave your changes uncommitted.\n";
const feedback = { kind: "change_refused", gate: "mutation", detail: "2 went unnoticed." } as const;
const refusedOnce: Continuation = { interrupted: false, feedback, session: "s-1" };
const price = { path: "src/price.ts", line: 12, wrong: "`round();` left out; `<=` for `<`" };
const cart = { path: "src/cart.ts", line: 3, wrong: "`add();` left out" };

const briefOver = (lines: (typeof price)[], continues = refusedOnce, more: { gates?: [] } = {}) =>
  briefOfShortMend({
    mend: { gate: "mutation", lines },
    gates,
    remoteChecks,
    guidance,
    continues,
    ...more,
  });

const FRAME =
  "You are mending one refusal of a change to this repository, and that is the whole of this step. The change is done and in this folder: only tests are missing.";
const WHAT_TO_DO = [
  "Write the tests that notice this: they pass on the code as it is, and at least one of them fails whenever a line is made wrong as told above.",
  "Change no other file, unless no test can hold a line, and take away or loosen no test that is there.",
].join("\n");
const OVER_ONE_LINE = [
  "The check mutation refused the change: it made one line of it wrong, and no test failed. The line, and what was made wrong there:",
  "- src/price.ts, line 12: `round();` left out; `<=` for `<`",
  WHAT_TO_DO,
].join("\n");
const OVER_TWO_LINES = [
  "The check mutation refused the change: it made 2 lines of it wrong, one wrong change at a time, and no test failed. The lines, and what was made wrong at each:",
  "- src/price.ts, line 12: `round();` left out; `<=` for `<`",
  "- src/cart.ts, line 3: `add();` left out",
  WHAT_TO_DO,
].join("\n");
const CHECKS = [
  "After your run ends, these checks are run on your work, in this order, and every one has to pass:",
  "- tests: `pnpm test`",
  "A check that needs what this run is not given, such as a port, the list of processes or a place to write, fails here for that reason and not for the step's.",
].join("\n");
const COMMITTED_BY_BOROS =
  "boros writes the commit message of each step from its title, and ends it with a line for each `Refs #<n>` that the request asks for, and none that closes an issue.";
const GUIDANCE = "Leave your changes uncommitted.";
const REPORT =
  "End with your report: whether the step is done, you are blocked because the work itself cannot be done, what is left is out of your reach, or what stops you is a fault outside this folder that no change in it can mend; what you did or what stops you; each check you could not run here; each thing the step asks that you did not do; the reading you took where the step left a choice; and what you saw outside the step and left alone.";

describe("the brief of a run that mends the refused lines of a change", () => {
  it.each([
    ["one line", [price], OVER_ONE_LINE],
    ["several lines", [price, cart], OVER_TWO_LINES],
  ])("says what went unnoticed at %s, what every run is told, and nothing else", (_what, lines, asked) => {
    expect(briefOver(lines)).toEqual({
      opening: [FRAME, asked, CHECKS, COMMITTED_BY_BOROS, GUIDANCE, REPORT].join("\n\n"),
      followUp: [asked, REPORT].join("\n\n"),
    });
  });

  it("names no check of this machine when the project has none", () => {
    expect(briefOver([price], refusedOnce, { gates: [] }).opening).toBe(
      [FRAME, OVER_ONE_LINE, COMMITTED_BY_BOROS, GUIDANCE, REPORT].join("\n\n"),
    );
  });

  it.each([
    [
      "was cut short",
      { interrupted: true },
      "An earlier run of this step was cut short. Part of its work may be in this folder: look at what changed before you go on.",
      "You were cut short. Go on with the step from where you stopped.",
    ],
    [
      "was stopped by something outside",
      { faultOutside: "The disk is full." },
      "An earlier run of this step said that what stopped it is outside this folder: The disk is full.\nThe step was taken up again since. See first whether that still stops you. Part of its work may be in this folder: look at what changed before you go on.",
      "You said that what stopped you is outside this folder: The disk is full.\nThe step was taken up again since. See first whether that still stops you. Then go on with the step from where you stopped.",
    ],
  ])(
    "tells a new session the lines and that the run before it %s, and the same session only the second",
    (_how, stop, toldAnew, toldAgain) => {
      expect(briefOver([price], { ...refusedOnce, ...stop })).toEqual({
        opening: [FRAME, OVER_ONE_LINE, CHECKS, COMMITTED_BY_BOROS, GUIDANCE, toldAnew, REPORT].join("\n\n"),
        followUp: [toldAgain, REPORT].join("\n\n"),
      });
    },
  );

  it("parses with as many lines as a mend may have, each as long as the log holds", () => {
    const longest = { path: filled("src/", 1_024), line: 100_000, wrong: filled("`<=` for `<` ", 2_000) };
    const brief = briefOfShortMend({
      mend: {
        gate: filled("mutation", MAX_GATE_NAME_CHARS),
        lines: Array.from({ length: MOST_LINES_OF_A_SHORT_MEND }, () => longest),
      },
      gates,
      guidance: filled("Leave style to the linter.", 5_000),
      continues: { ...refusedOnce, faultOutside: filled("The disk is full.", MAX_SUMMARY_CHARS) },
    });
    expect(BriefSchema.safeParse(brief).data).toEqual(brief);
  });
});
