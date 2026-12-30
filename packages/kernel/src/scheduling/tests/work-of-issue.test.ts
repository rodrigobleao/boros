import { describe, expect, it } from "vitest";
import { KINDS_OF_ISSUE_WORK, SIZES_OF_ISSUE_WORK } from "../work-of-issue.ts";

describe("the work of an issue", () => {
  it("is of one of four kinds and of one of three sizes", () => {
    expect(KINDS_OF_ISSUE_WORK).toEqual(["security_flaw", "defect", "improvement", "clean_up"]);
    expect(SIZES_OF_ISSUE_WORK).toEqual(["small", "medium", "large"]);
  });
});
