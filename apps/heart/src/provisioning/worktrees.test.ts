import { describe, expect, it } from "vitest";
import { cardIdOfFolder, worktreeFolder, worktreeKey } from "./worktrees";

describe("worktreeFolder", () => {
  it("names an issue-reference card's folder without '#'", () => {
    expect(worktreeFolder("boros#1148")).toBe("boros-1148");
  });
  it("leaves a plain card id as it is", () => {
    expect(worktreeFolder("FIX-12")).toBe("FIX-12");
  });
  it("maps a running-card key to its folder path", () => {
    expect(worktreeKey("boros/boros#1148")).toBe("boros/boros-1148");
  });
  it("reads an issue reference back from its folder", () => {
    expect(cardIdOfFolder("boros-1148")).toBe("boros#1148");
  });
});
