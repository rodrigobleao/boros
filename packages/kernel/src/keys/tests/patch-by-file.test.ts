import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { PATHS_OF_PATCHES, patchWithLines, plainLineText } from "../../testing/patches.ts";
import { addedLinesOfPatch, readPatchByFile } from "../added-lines.ts";

function patchOfLines(...lines: string[]): string {
  return `${lines.join("\n")}\n`;
}

function removedCountsIn(patch: string): Record<string, number> {
  return Object.fromEntries(readPatchByFile(patch).removedCountByOldPath);
}

function hunksIn(patch: string): Record<string, unknown> {
  return Object.fromEntries(readPatchByFile(patch).hunksByNewPath);
}

const PATCH_WITH_A_PART_THAT_NAMES_NO_FILE = patchOfLines(
  "diff --git a/a.ts b/a.ts",
  "--- a/a.ts",
  "+++ b/a.ts",
  "@@ -1 +1 @@",
  "-old",
  "+new",
  "diff --git a/logo.png b/logo.png",
  "@@ -5 +5 @@",
  "-x",
  "+y",
);

const PATCH_WITH_A_HUNK_THAT_ENDS_IN_REMOVED_LINES = patchOfLines(
  "--- a/first.ts",
  "+++ b/first.ts",
  "@@ -1,5 +1,2 @@",
  " keep",
  "+added",
  "-gone",
  "--- a/not-a-file.ts",
  "-+++ b/not-a-file.ts",
  "-diff --git a/x b/x",
  "--- a/second.ts",
  "+++ b/second.ts",
  "@@ -7 +7 @@",
  "-old",
  "+new",
);

describe("the lines that a patch removes", () => {
  it("are counted under the path before the change, also in a file that is deleted or renamed", () => {
    const patch = patchOfLines(
      "diff --git a/a.ts b/a.ts",
      "--- a/a.ts",
      "+++ b/a.ts",
      "@@ -3,2 +3 @@",
      "-old",
      "-older",
      "+new",
      "diff --git a/gone.ts b/gone.ts",
      "deleted file mode 100644",
      "--- a/gone.ts",
      "+++ /dev/null",
      "@@ -1,2 +0,0 @@",
      "-one",
      "-two",
      "diff --git a/old/name.ts b/new/name.ts",
      "similarity index 90%",
      "rename from old/name.ts",
      "rename to new/name.ts",
      "--- a/old/name.ts",
      "+++ b/new/name.ts",
      "@@ -4,3 +4,3 @@",
      " keep",
      "-before",
      "+after",
      " keep",
    );

    expect(removedCountsIn(patch)).toEqual({ "a.ts": 2, "gone.ts": 2, "old/name.ts": 1 });
    expect(addedLinesOfPatch(patch)).toEqual([
      { file: { kind: "named", path: "a.ts" }, line: 3, text: "new" },
      { file: { kind: "named", path: "new/name.ts" }, line: 5, text: "after" },
    ]);
  });

  it("are added up over the hunks of a file, and one of them may leave its count out", () => {
    const patch = patchOfLines(
      "--- a/a.ts",
      "+++ b/a.ts",
      "@@ -7 +6,0 @@",
      "-only this",
      "@@ -12,3 +11,2 @@",
      " keep",
      "-gone",
      " keep",
    );

    expect(removedCountsIn(patch)).toEqual({ "a.ts": 2 });
  });

  it.each([
    ["a/with space.md\t", "with space.md"],
    ["one.ts\t2026-12-22 10:00:00", "one.ts"],
    ["a/a/in a folder named a.ts\t", "a/in a folder named a.ts"],
    ["b/in a folder named b.ts\t", "b/in a folder named b.ts"],
    ['"a/caf\\303\\251.ts"', "café.ts"],
    ['"a/tab\\tin name.txt"\t', "tab\tin name.txt"],
    ['"a/not utf-8 \\377.txt"\t', '"a/not utf-8 \\377.txt"'],
  ])("are counted under the path that git writes as %s", (headerPath, path) => {
    const patch = patchOfLines(`--- ${headerPath}`, "+++ b/after.ts", "@@ -1 +0,0 @@", "-gone");

    expect(removedCountsIn(patch)).toEqual({ [path]: 1 });
  });

  it("are counted to the end of a hunk that ends in them, also when one looks like a header", () => {
    const patch = PATCH_WITH_A_HUNK_THAT_ENDS_IN_REMOVED_LINES;

    expect(removedCountsIn(patch)).toEqual({ "first.ts": 4, "second.ts": 1 });
    expect(addedLinesOfPatch(patch)).toEqual([
      { file: { kind: "named", path: "first.ts" }, line: 2, text: "added" },
      { file: { kind: "named", path: "second.ts" }, line: 7, text: "new" },
    ]);
  });

  it("are counted for no file in a part of the patch that does not name one on both sides", () => {
    const patchWithNoNewPath = patchOfLines("--- a/a.ts", "@@ -1 +1 @@", "-old", "+new");
    const patchWithNoOldPath = patchOfLines("+++ b/a.ts", "@@ -1 +1 @@", "-old", "+new");
    const patchThatForgetsTheOldPath = `${PATCH_WITH_A_PART_THAT_NAMES_NO_FILE}diff --git a/b.ts b/b.ts\n${patchWithNoOldPath}`;

    expect(removedCountsIn(PATCH_WITH_A_PART_THAT_NAMES_NO_FILE)).toEqual({ "a.ts": 1 });
    expect(removedCountsIn(patchThatForgetsTheOldPath)).toEqual({ "a.ts": 1 });
    expect(removedCountsIn(patchWithNoNewPath)).toEqual({});
    expect(removedCountsIn(patchWithNoOldPath)).toEqual({});
  });

  it("stay with their file after a line that starts like the header of a file and is none", () => {
    const patch = patchOfLines(
      "--- a/a.ts",
      "+++ b/a.ts",
      "diff -u a/a.ts b/a.ts",
      "@@ -1 +1 @@",
      "-old",
      "+new",
    );

    expect(removedCountsIn(patch)).toEqual({ "a.ts": 1 });
  });

  it("are none in a patch that only adds, and none in no patch at all", () => {
    expect(removedCountsIn(patchOfLines("--- /dev/null", "+++ b/new.ts", "@@ -0,0 +1 @@", "+line"))).toEqual(
      {},
    );
    expect(removedCountsIn("")).toEqual({});
  });

  it("are all counted, under the paths that the generator of patches wrote", async () => {
    await fc.assert(
      fc.property(patchWithLines(plainLineText), (patch) => {
        const { removedCountByOldPath } = readPatchByFile(patch.text);
        const removed = patch.notAdded.filter(({ side }) => side === "removed");

        expect(PATHS_OF_PATCHES).toEqual(expect.arrayContaining([...removedCountByOldPath.keys()]));
        expect([...removedCountByOldPath.values()].reduce((sum, count) => sum + count, 0)).toBe(
          removed.length,
        );
      }),
    );
  });
});

describe("the hunks of a patch", () => {
  it("are kept under the path after the change, with their start, their count and their rows", () => {
    const patch = patchOfLines(
      "--- a/a.ts",
      "+++ b/b.ts",
      "@@ -1 +1 @@",
      "-old",
      "\\ No newline at end of file",
      "+new",
      "\\ No newline at end of file",
      "@@ -9,2 +9,0 @@",
      "-gone",
      "-too",
      "@@ -20,2 +18,3 @@ export function last() {",
      " kept",
      "+more",
      "",
    );

    expect(hunksIn(patch)).toEqual({
      "b.ts": [
        { newStart: 1, newCount: 1, rows: ["-old", "+new"] },
        { newStart: 9, newCount: 0, rows: ["-gone", "-too"] },
        { newStart: 18, newCount: 3, rows: [" kept", "+more", ""] },
      ],
    });
  });

  it("end only when the lines of both sides are used up, so a removed line is never a header", () => {
    expect(hunksIn(PATCH_WITH_A_HUNK_THAT_ENDS_IN_REMOVED_LINES)).toEqual({
      "first.ts": [
        {
          newStart: 1,
          newCount: 2,
          rows: [
            " keep",
            "+added",
            "-gone",
            "--- a/not-a-file.ts",
            "-+++ b/not-a-file.ts",
            "-diff --git a/x b/x",
          ],
        },
      ],
      "second.ts": [{ newStart: 7, newCount: 1, rows: ["-old", "+new"] }],
    });
  });

  it("hold a line of code that looks like a line of the patch", () => {
    const rows = [" let n = 0;", "+++ n;", "+@@ -9,9 +9,9 @@", " --- n;", "+diff --git a/x b/x", " done();"];
    const patch = patchOfLines("--- a/counter.ts", "+++ b/counter.ts", "@@ -1,3 +1,6 @@", ...rows);

    expect(hunksIn(patch)).toEqual({ "counter.ts": [{ newStart: 1, newCount: 6, rows }] });
    expect(addedLinesOfPatch(patch).map(({ line }) => line)).toEqual([2, 3, 5]);
  });

  it("start at a line that begins with the marks, and not at one that holds them further on", () => {
    const patch = patchOfLines(
      "--- a/a.ts",
      "+++ b/a.ts",
      "note @@ -1 +7,2 @@",
      "@@ -1 +1 @@",
      "-old",
      "+new",
    );

    expect(hunksIn(patch)).toEqual({ "a.ts": [{ newStart: 1, newCount: 1, rows: ["-old", "+new"] }] });
    expect(removedCountsIn(patch)).toEqual({ "a.ts": 1 });
    expect(addedLinesOfPatch(patch)).toEqual([
      { file: { kind: "named", path: "a.ts" }, line: 1, text: "new" },
    ]);
  });

  it("are kept under the header as git wrote it when the name in it could not be read", () => {
    const patch = patchOfLines("--- /dev/null", '+++ "b/not utf-8 \\377.txt"\t', "@@ -0,0 +1 @@", "+text");

    expect(hunksIn(patch)).toEqual({
      '"b/not utf-8 \\377.txt"': [{ newStart: 1, newCount: 1, rows: ["+text"] }],
    });
    expect(addedLinesOfPatch(patch)).toEqual([{ file: { kind: "unreadable" }, line: 1, text: "text" }]);
  });

  it("are none for a part of the patch that names no file after the change", () => {
    expect(hunksIn(PATCH_WITH_A_PART_THAT_NAMES_NO_FILE)).toEqual({
      "a.ts": [{ newStart: 1, newCount: 1, rows: ["-old", "+new"] }],
    });
    expect(hunksIn(patchOfLines("--- a/a.ts", "@@ -1 +1 @@", "-old", "+new"))).toEqual({});
  });
});
