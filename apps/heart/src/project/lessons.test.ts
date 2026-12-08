import { describe, expect, it } from "vitest";
import { onlyHeartLessons } from "./lessons";

const diff = (...lines: string[]) =>
  [
    "diff --git a/.claude/rules/lessons.md b/.claude/rules/lessons.md",
    "--- a/.claude/rules/lessons.md",
    "+++ b/.claude/rules/lessons.md",
    "@@ -3,0 +4,2 @@",
    ...lines,
  ].join("\n");

describe("onlyHeartLessons", () => {
  const heart = [diff("+- remember Y (APP-1)"), diff("+- remember W (APP-1)")];

  it("accepts a branch change made only of the heart's lines", () => {
    expect(onlyHeartLessons(diff("+- remember Y (APP-1)", "+- remember W (APP-1)"), heart)).toBe(true);
  });

  it("accepts a branch that no longer changes the file", () => {
    expect(onlyHeartLessons("", heart)).toBe(true);
  });

  it("rejects a line the heart did not add", () => {
    expect(onlyHeartLessons(diff("+- remember Y (APP-1)", "+- mine (APP-1)"), heart)).toBe(false);
  });

  it("rejects a removed line", () => {
    expect(onlyHeartLessons(diff("-- remember Z (APP-2)", "+- remember Y (APP-1)"), heart)).toBe(false);
  });

  it("rejects a heart line added more times than the heart added it", () => {
    expect(onlyHeartLessons(diff("+- remember Y (APP-1)", "+- remember Y (APP-1)"), heart)).toBe(false);
  });

  it("does not take the diff headers for changed lines", () => {
    expect(onlyHeartLessons(diff("+- remember Y (APP-1)"), [diff("+- remember Y (APP-1)")])).toBe(true);
  });
});
