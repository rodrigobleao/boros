import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { patchWithLines, plainLineText } from "../../testing/patches.ts";
import { addedLinesOfPatch } from "../added-lines.ts";

function patchOfOneFile(headerPath: string, ...hunk: string[]): string {
  return [
    "diff --git a/x b/x",
    "index 1111111..2222222 100644",
    "--- a/x",
    `+++ ${headerPath}`,
    ...hunk,
    "",
  ].join("\n");
}

describe("the lines that a patch adds", () => {
  it("are numbered from the header of their hunk, in the file after the change", () => {
    const patch = patchOfOneFile(
      "b/src/a.ts",
      "@@ -10,4 +12,5 @@ export function a() {",
      " kept",
      "-gone",
      "+new",
      "+newer",
      " kept",
      " kept",
    );

    expect(addedLinesOfPatch(patch)).toEqual([
      { file: { kind: "named", path: "src/a.ts" }, line: 13, text: "new" },
      { file: { kind: "named", path: "src/a.ts" }, line: 14, text: "newer" },
    ]);
  });

  it("count one line on a side of a hunk whose header gives no count", () => {
    const patch = patchOfOneFile("b/a.ts", "@@ -3 +3 @@", "-old", "+new", "+++ b/looks like a header");

    expect(addedLinesOfPatch(patch)).toEqual([
      { file: { kind: "named", path: "a.ts" }, line: 3, text: "new" },
    ]);
  });

  it("hold a line that starts like a header when the hunk has room for it", () => {
    const patch = patchOfOneFile(
      "b/a.ts",
      "@@ -1,2 +1,2 @@",
      "--- a/removed",
      "-- a/removed too",
      "+++ b/added",
      "+@@ -1 +1 @@",
    );

    expect(addedLinesOfPatch(patch)).toEqual([
      { file: { kind: "named", path: "a.ts" }, line: 1, text: "++ b/added" },
      { file: { kind: "named", path: "a.ts" }, line: 2, text: "@@ -1 +1 @@" },
    ]);
  });

  it("skip the mark of a missing newline inside a hunk", () => {
    const patch = patchOfOneFile(
      "b/a.ts",
      "@@ -1 +1,2 @@",
      "-old",
      "\\ No newline at end of file",
      "+new",
      "+newer",
    );

    expect(addedLinesOfPatch(patch)).toEqual([
      { file: { kind: "named", path: "a.ts" }, line: 1, text: "new" },
      { file: { kind: "named", path: "a.ts" }, line: 2, text: "newer" },
    ]);
  });

  it("take a line with no mark inside a hunk for a line both sides keep", () => {
    const patch = patchOfOneFile("b/a.ts", "@@ -1,2 +1,3 @@", "", "-old", "+new", " kept");

    expect(addedLinesOfPatch(patch)).toEqual([
      { file: { kind: "named", path: "a.ts" }, line: 2, text: "new" },
    ]);
  });

  it("are none in a file that the change deletes", () => {
    const patch = patchOfOneFile("/dev/null", "@@ -1,2 +0,0 @@", "-one", "-two");

    expect(addedLinesOfPatch(patch)).toEqual([]);
  });

  it("are under no path in a patch that names no file", () => {
    expect(addedLinesOfPatch("@@ -0,0 +1 @@\n+text\n")).toEqual([
      { file: { kind: "named", path: "" }, line: 1, text: "text" },
    ]);
  });

  it("are under no path, and not under the one before, in a part of the patch that names no file", () => {
    const patch = [
      patchOfOneFile("b/a.ts", "@@ -1 +1 @@", "-old", "+new"),
      "diff --git a/logo.png b/logo.png\n@@ -5 +5 @@\n-x\n+y\n",
    ].join("");

    expect(addedLinesOfPatch(patch)).toEqual([
      { file: { kind: "named", path: "a.ts" }, line: 1, text: "new" },
      { file: { kind: "named", path: "" }, line: 5, text: "y" },
    ]);
  });

  it("are none in a file that only loses lines, in a file that is not text and in no patch at all", () => {
    const binary = "diff --git a/logo.png b/logo.png\nBinary files a/logo.png and b/logo.png differ\n";

    expect(addedLinesOfPatch(patchOfOneFile("b/a.ts", "@@ -1,2 +1 @@", " kept", "-gone"))).toEqual([]);
    expect(addedLinesOfPatch(binary)).toEqual([]);
    expect(addedLinesOfPatch("")).toEqual([]);
  });

  it("are read from each file of the patch under its own path", () => {
    const patch = [
      patchOfOneFile("b/one.ts", "@@ -0,0 +1 @@", "+first"),
      patchOfOneFile("b/two.ts", "@@ -5,0 +6,1 @@", "+second"),
    ].join("");

    expect(addedLinesOfPatch(patch)).toEqual([
      { file: { kind: "named", path: "one.ts" }, line: 1, text: "first" },
      { file: { kind: "named", path: "two.ts" }, line: 6, text: "second" },
    ]);
  });

  it.each([
    ["b/with space.md\t", "with space.md"],
    ["b/b/in a folder named b.ts\t", "b/in a folder named b.ts"],
    ["no-prefix.ts", "no-prefix.ts"],
    ['"b/caf\\303\\251.ts"', "café.ts"],
    ["b/dated.ts\t2026-12-22 10:01:00", "dated.ts"],
    ["one.ts\t2026-12-22 10:01:00\tand more", "one.ts"],
    ['"b/caf\\303\\251.ts"\t2026-12-22 10:01:00', "café.ts"],
    ['"b/say \\"hi\\".txt"\t', 'say "hi".txt'],
    ['"b/\\"hi\\".txt"', '"hi".txt'],
    ['"b/back\\\\slash.txt"', "back\\slash.txt"],
    ['"b/bell\\a.txt"', "bell\u0007.txt"],
    ['"b/back\\bspace.txt"', "back\bspace.txt"],
    ['"b/tab\\tin name.txt"\t', "tab\tin name.txt"],
    ['"b/ends in a tab\\t"\t', "ends in a tab\t"],
    ['"b/new\\nline.txt"', "new\nline.txt"],
    ['"b/vertical\\vtab.txt"', "vertical\u000btab.txt"],
    ['"b/form\\ffeed.txt"', "form\ffeed.txt"],
    ['"b/carriage\\rreturn.txt"', "carriage\rreturn.txt"],
    ['"b/start\\001.txt"', "start\u0001.txt"],
  ])("are under the path that git writes as %s", (headerPath, path) => {
    expect(addedLinesOfPatch(patchOfOneFile(headerPath, "@@ -0,0 +1 @@", "+text"))).toEqual([
      { file: { kind: "named", path }, line: 1, text: "text" },
    ]);
  });

  it("are in a file whose name could not be read when git writes bytes that are no text, and only in that file", () => {
    const patch = [
      patchOfOneFile('"b/not utf-8 \\377.txt"\t', "@@ -0,0 +1 @@", "+text"),
      patchOfOneFile("b/named.ts", "@@ -0,0 +1 @@", "+more text"),
    ].join("");

    expect(addedLinesOfPatch(patch)).toEqual([
      { file: { kind: "unreadable" }, line: 1, text: "text" },
      { file: { kind: "named", path: "named.ts" }, line: 1, text: "more text" },
    ]);
  });

  it("are the ones the generator of patches wrote, with their paths and lines", async () => {
    await fc.assert(
      fc.property(patchWithLines(plainLineText), (patch) => {
        expect(addedLinesOfPatch(patch.text)).toEqual(
          patch.added.map(({ file, line, text }) => ({ file, line, text })),
        );
      }),
    );
  });
});
