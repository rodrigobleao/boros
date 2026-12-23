import { describe, expect, it } from "vitest";
import { REVIEW_VERDICT_JSON_SCHEMA, ReviewVerdictSchema } from "./run-contract.ts";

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
