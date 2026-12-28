import { describe, expect, it } from "vitest";
import { GateSpecSchema } from "../../project/project.ts";
import { type BriefInput, briefOf } from "../brief.ts";

const STEP_TEXT = "Leave your changes uncommitted.";

const step: BriefInput = {
  intent: "Let readers search the catalogue by author.",
  step: 0,
  steps: 2,
  title: "Add the search endpoint",
  instructions: "Expose GET /books?author= and cover it with a test.",
  gates: [GateSpecSchema.parse({ name: "tests", command: ["pnpm", "test"] })],
  guidance: `${STEP_TEXT}\n`,
};

const STEP_TOLD = "Step 1 of 2: Add the search endpoint\nExpose GET /books?author= and cover it with a test.";
const designNotes = "A design note that the request names: docs/design/search.md\nSearch by author.";

describe("the design notes in the brief of a run", () => {
  it("are shown right after the step text, which comes after the step and the checks", () => {
    const { opening } = briefOf({ ...step, designNotes });
    expect(opening).toContain(`\n\n${STEP_TOLD}\n\nAfter your run ends, these checks are run on your work, `);
    expect(opening).toContain(`\n\n${STEP_TEXT}\n\n${designNotes}\n\nEnd with your report: `);
  });

  it("are shown before what an earlier run of the step left", () => {
    const continues = { interrupted: true };
    expect(briefOf({ ...step, continues, designNotes }).opening).toContain(
      `\n\n${STEP_TEXT}\n\n${designNotes}\n\nAn earlier run of this step was cut short. `,
    );
  });

  it("are not told again to an agent that goes on in its session", () => {
    const feedback = { kind: "gate_failed", gate: "tests", detail: "expected 2, got 3" } as const;
    const continues = { interrupted: false, feedback, session: "s-1" };
    const { opening, followUp } = briefOf({ ...step, continues, designNotes });
    expect(opening).toContain(
      `\n\n${STEP_TEXT}\n\n${designNotes}\n\nAn earlier run of this step left its work in this folder, `,
    );
    expect(followUp).toBe(briefOf({ ...step, continues }).followUp);
  });

  it("leave the brief word for word as it was when they are missing or empty", () => {
    const before = briefOf(step);
    expect(before.opening).toContain(`\n\n${STEP_TEXT}\n\nEnd with your report: `);
    expect(briefOf({ ...step, designNotes: "" })).toEqual(before);
    expect(briefOf({ ...step, designNotes: undefined })).toEqual(before);
  });
});
