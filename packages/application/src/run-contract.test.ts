import { describe, expect, it } from "vitest";
import {
  BriefSchema,
  REVIEW_VERDICT_JSON_SCHEMA,
  ReviewVerdictSchema,
  RUN_VERDICT_JSON_SCHEMA,
  RunEndingSchema,
} from "./run-contract.ts";

const finding = {
  path: "src/model.ts",
  line: 12,
  problem: "It rounds too early.",
  evidence: "The test fails.",
};

describe("the verdict of a reviewer", () => {
  it("is refused when it approves and lists findings, at the findings, saying how to answer", () => {
    const read = ReviewVerdictSchema.safeParse({ verdict: "approve", findings: [finding] });

    expect(read.success).toBe(false);
    expect(read.error?.issues).toEqual([
      expect.objectContaining({
        path: ["findings"],
        message: "An approval lists no findings: answer reject with them, or approve with none",
      }),
    ]);
  });

  it.each([
    ["an approval with no findings", { verdict: "approve", findings: [] }],
    ["an approval that leaves the findings out", { verdict: "approve" }],
    ["a rejection with findings", { verdict: "reject", findings: [finding] }],
    ["a rejection with none, which is read later", { verdict: "reject", findings: [] }],
  ])("reads %s", (_what, answer) => {
    expect(ReviewVerdictSchema.safeParse(answer).success).toBe(true);
  });

  it("tells the reviewer up front that an approval lists no findings", () => {
    expect(REVIEW_VERDICT_JSON_SCHEMA.properties.verdict.description).toBe(
      "approve when you found no problem that has evidence, with an empty list of findings; reject otherwise",
    );
    expect(REVIEW_VERDICT_JSON_SCHEMA.properties.findings.description).toBe(
      "One entry for each problem. Empty when you approve: an approval that lists one is refused.",
    );
  });
});

describe("the answer of a run of a step", () => {
  it("no longer stops as blocked a complete step for a check it cannot run, as it stopped 9 of 22 first tries", () => {
    const { description } = RUN_VERDICT_JSON_SCHEMA.properties.status;

    expect(description).not.toContain("the checks pass;");
    expect(description).toContain(
      "done when the work of the step is complete and the checks you could run pass",
    );
    expect(description).toContain(
      "A check you cannot run here is run for you elsewhere: it does not make you blocked, and you name it in your summary.",
    );
    expect(description).toContain("blocked only when the work itself cannot be done");
  });

  it("asks a summary for every part of the report that the brief asks for, with no room of two sentences", () => {
    expect(RUN_VERDICT_JSON_SCHEMA.properties.summary.description).toBe(
      "What you did or what stops you; each check you could not run here; each thing the step asks that you did not do; the reading you took where the step left a choice; and what you saw outside the step and left alone",
    );
  });
});

describe("a run that its runtime put off", () => {
  it("keeps the model that is held, spelled as a route spells it", () => {
    const held = { kind: "postponed", why: "Out of quota.", model: "claude-opus-5-6" };
    expect(RunEndingSchema.parse(held)).toEqual(held);
    expect(RunEndingSchema.safeParse({ ...held, model: "" }).success).toBe(false);
  });

  it("holds the whole runtime when it names no model", () => {
    expect(RunEndingSchema.parse({ kind: "postponed", why: "Out of quota." })).not.toHaveProperty("model");
  });
});

describe("the brief of a run", () => {
  it.each(["opening", "followUp"])(
    "is taken with an %s as long as the limit, and refused one longer",
    (part) => {
      const briefWith = (length: number) => ({ opening: "Write it.", [part]: "x".repeat(length) });
      expect(BriefSchema.safeParse(briefWith(80_000)).success).toBe(true);
      expect(BriefSchema.safeParse(briefWith(80_001)).success).toBe(false);
    },
  );
});
