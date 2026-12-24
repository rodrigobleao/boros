import { describe, expect, it } from "vitest";
import { REVIEW_VERDICT_JSON_SCHEMA, ReviewVerdictSchema, RunEndingSchema } from "./run-contract.ts";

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
