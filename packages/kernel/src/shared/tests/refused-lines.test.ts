import { describe, expect, it } from "vitest";
import { LINE_THAT_OPENS_REFUSED_LINES } from "../../index.ts";

describe("the line that opens the refused lines", () => {
  it("is the one that the mutation tool prints and that a reader of its output looks for", () => {
    expect(LINE_THAT_OPENS_REFUSED_LINES).toBe("The mutation gate refused these lines of the change:");
  });
});
