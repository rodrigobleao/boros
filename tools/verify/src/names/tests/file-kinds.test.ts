import { describe, expect, it } from "vitest";
import { canFileDeclareTests } from "../file-kinds.ts";

describe("a file that can declare tests", () => {
  it("is a test file, or a file of a folder of contract suites", () => {
    const paths = [
      "packages/kernel/src/plan/tests/risk.test.ts",
      "packages/application/src/testing/work-store-contract.ts",
      "packages/kernel/src/plan/risk.ts",
      "packages/kernel/src/testing.ts",
    ];

    expect(paths.filter(canFileDeclareTests)).toEqual([
      "packages/kernel/src/plan/tests/risk.test.ts",
      "packages/application/src/testing/work-store-contract.ts",
    ]);
  });
});
