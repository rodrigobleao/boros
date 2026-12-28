import { describe, expect, it } from "vitest";
import {
  CauseLiesInSchema,
  isPartOfBorosChanged,
  MAX_PART_OF_BOROS_NAME_CHARS,
  MAX_PART_OF_BOROS_PATH_CHARS,
  MAX_PART_OF_BOROS_PATHS,
  PartOfBorosSchema,
} from "../part-of-boros.ts";

const RULE = { kind: "rule", name: "no-comment", paths: ["lint-rules/no-comment.grit"] };

function isPart(changed: object): boolean {
  return PartOfBorosSchema.safeParse({ ...RULE, ...changed }).success;
}

describe("a part of boros", () => {
  it.each(["rule", "brief", "gate", "setup"])("may be a %s", (kind) => {
    expect(PartOfBorosSchema.parse({ ...RULE, kind })).toEqual({ ...RULE, kind });
  });

  it("is of no other kind", () => {
    expect(isPart({ kind: "work" })).toBe(false);
    expect(isPart({ kind: undefined })).toBe(false);
  });

  it("has a name of one character to the longest that is kept", () => {
    expect(isPart({ name: "" })).toBe(false);
    expect(isPart({ name: "n" })).toBe(true);
    expect(isPart({ name: "n".repeat(MAX_PART_OF_BOROS_NAME_CHARS) })).toBe(true);
    expect(isPart({ name: "n".repeat(MAX_PART_OF_BOROS_NAME_CHARS + 1) })).toBe(false);
  });

  it("has no path when nobody could say one, and otherwise as many as are kept, each of a length that is", () => {
    const paths = (count: number) => Array.from({ length: count }, (_, index) => `docs/${index}.md`);
    expect(isPart({ paths: [] })).toBe(true);
    expect(isPart({ paths: paths(MAX_PART_OF_BOROS_PATHS) })).toBe(true);
    expect(isPart({ paths: paths(MAX_PART_OF_BOROS_PATHS + 1) })).toBe(false);
    expect(isPart({ paths: [""] })).toBe(false);
    expect(isPart({ paths: ["p".repeat(MAX_PART_OF_BOROS_PATH_CHARS)] })).toBe(true);
    expect(isPart({ paths: ["p".repeat(MAX_PART_OF_BOROS_PATH_CHARS + 1)] })).toBe(false);
  });
});

describe("where the cause of a park lies", () => {
  it("is the work, or boros with the part that it is", () => {
    expect(CauseLiesInSchema.parse({ kind: "work" })).toEqual({ kind: "work" });
    expect(CauseLiesInSchema.parse({ kind: "boros", part: RULE })).toEqual({ kind: "boros", part: RULE });
    expect(CauseLiesInSchema.safeParse({ kind: "boros" }).success).toBe(false);
    expect(CauseLiesInSchema.safeParse({ kind: "machine" }).success).toBe(false);
  });
});

describe("whether a part of boros was changed", () => {
  const FILE = "lint-rules/no-comment.grit";
  const FOLDER = "packages/cli/skills";

  it.each([
    ["the same path", [FILE], [FILE], true],
    ["the same path after others", [FILE], ["README.md", FILE], true],
    ["a file right in a folder", [FOLDER], ["packages/cli/skills/review.md"], true],
    ["a file deep below a folder", [FOLDER], ["packages/cli/skills/review/words.md"], true],
    ["one of several paths", ["docs/tour.md", FILE], [FILE], true],
    [
      "a folder whose name only starts with the same letters",
      [FOLDER],
      ["packages/cli/skills-old/a.md"],
      false,
    ],
    ["a file whose name only starts with the same letters", [FILE], [`${FILE}.bak`], false],
    ["the folder that holds the path", [FILE], ["lint-rules"], false],
    ["a path that only ends the same", ["no-comment.grit"], [FILE], false],
    ["another file of the same folder", [FILE], ["lint-rules/no-clock.grit"], false],
    ["no path of the part", [], [FILE], false],
    ["no changed path", [FILE], [], false],
  ])("reads %s", (_what, paths, changedPaths, expected) => {
    expect(isPartOfBorosChanged({ kind: "rule", name: "no-comment", paths }, changedPaths)).toBe(expected);
  });
});
