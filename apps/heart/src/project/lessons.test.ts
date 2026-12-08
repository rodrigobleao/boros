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
  const heart = [diff("+# Lessons", "+- remember Y (APP-1)"), diff("+- remember W (APP-1)")];
  const file = (...lines: string[]) => `${lines.join("\n")}\n`;
  const full = file("# Lessons", "- remember Z (APP-2)", "- remember Y (APP-1)", "- remember W (APP-1)");

  it("accepts a branch change made only of the heart's lines", () => {
    expect(
      onlyHeartLessons(diff("+# Lessons", "+- remember Y (APP-1)", "+- remember W (APP-1)"), heart, full),
    ).toBe(true);
  });

  it("accepts a heart line the default branch also gained, still in the file", () => {
    expect(onlyHeartLessons(diff("+- remember Y (APP-1)", "+- remember W (APP-1)"), heart, full)).toBe(true);
  });

  it("rejects a line the heart did not add", () => {
    const mine = file("# Lessons", "- remember Y (APP-1)", "- remember W (APP-1)", "- mine (APP-1)");
    expect(
      onlyHeartLessons(
        diff("+# Lessons", "+- remember Y (APP-1)", "+- remember W (APP-1)", "+- mine (APP-1)"),
        heart,
        mine,
      ),
    ).toBe(false);
  });

  it("rejects a removed line", () => {
    expect(onlyHeartLessons(diff("-- remember Z (APP-2)", "+- remember Y (APP-1)"), heart, full)).toBe(false);
  });

  it("rejects a branch that dropped a line the heart added", () => {
    const dropped = file("# Lessons", "- remember W (APP-1)");
    expect(onlyHeartLessons(diff("+# Lessons", "+- remember W (APP-1)"), heart, dropped)).toBe(false);
  });

  it("rejects a heart line added more times than the heart added it", () => {
    const twice = file("# Lessons", "- remember Y (APP-1)", "- remember Y (APP-1)", "- remember W (APP-1)");
    expect(
      onlyHeartLessons(
        diff("+# Lessons", "+- remember Y (APP-1)", "+- remember Y (APP-1)", "+- remember W (APP-1)"),
        heart,
        twice,
      ),
    ).toBe(false);
  });

  it("accepts a lesson the heart added again in a later run, present once", () => {
    const twice = [diff("+- remember Y (APP-1)"), diff("+- remember Y (APP-1)")];
    expect(
      onlyHeartLessons(diff("+- remember Y (APP-1)"), twice, file("# Lessons", "- remember Y (APP-1)")),
    ).toBe(true);
  });
});
