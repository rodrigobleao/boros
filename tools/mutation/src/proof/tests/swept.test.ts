import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, describe, expect, it } from "vitest";
import { readPatch } from "../../shared/patch.ts";
import type { Settings } from "../../shared/settings.ts";
import { writeIn } from "../../testing/shop.ts";
import { leftToTry, rowsOfTables, textBefore } from "../swept.ts";

const folder = mkdtempSync(join(tmpdir(), "boros-mutation-swept-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const LITTLE_WHILE_MS = 20;

const SETTINGS: Settings = {
  sources: ["src/**"],
  tests: ["**/*.test.ts"],
  notTried: [],
  notCopied: [],
  notInARun: [],
  keptVerdicts: true,
};

const FILE = "src/text.ts";
const TABLE = "tools/sweep/names/src.json";
const ROW = { file: FILE, name: "clip", to: "cutTextToWidth" };

const BEFORE = `// Cuts the text.
export function clip(text: string): string {
  return text.slice(0, 3); // three is enough
}
export const shown = clip("abc");
export const width = 3;
`;

const AFTER = `export function cutTextToWidth(text: string): string {
  return text.slice(0, 3);
}
export const shown = cutTextToWidth("abcd");
export function clip(text: string): string {
  return text;
}
`;

function linesOf(text: string): string[] {
  return text.split("\n").slice(0, -1);
}

function replacing(path: string, before: string, after: string): string {
  const removed = linesOf(before).map((line) => `-${line}`);
  const added = linesOf(after).map((line) => `+${line}`);
  const group = `@@ -1,${removed.length} +1,${added.length} @@`;
  return [
    `diff --git a/${path} b/${path}`,
    `--- a/${path}`,
    `+++ b/${path}`,
    group,
    ...removed,
    ...added,
    "",
  ].join("\n");
}

let roots = 0;
function project(files: Readonly<Record<string, string>>): string {
  const root = join(folder, `project-${++roots}`);
  for (const [path, text] of Object.entries(files)) writeIn(root, path, text);
  return root;
}

const anyChildLeftRunning = (): boolean => spawnSync("pgrep", ["-P", String(process.pid)]).status === 0;

const sorted = (lines: ReadonlySet<number> | undefined) =>
  [...(lines ?? [])].sort((one, other) => one - other);

describe("a file as it was before a change", () => {
  it("is made again from the file as it is and the groups of the patch", () => {
    const before = "one\ntwo\nthree\nfour\nfive\nsix\nseven\n";
    const after = "one\n2\nthree\nfour\nfive\nseven\neight\n";
    const patch = [
      "--- a/f.ts",
      "+++ b/f.ts",
      "@@ -1,3 +1,3 @@",
      " one",
      "-two",
      "+2",
      " three",
      "@@ -5,3 +5,3 @@",
      " five",
      "-six",
      " seven",
      "+eight",
      "",
    ].join("\n");

    expect(textBefore(after, readPatch(patch).groups.get("f.ts") ?? [])).toBe(before);
  });

  it("is made again where a group holds no line after the change", () => {
    const patch = "--- a/f.ts\n+++ b/f.ts\n@@ -2 +1,0 @@\n-two\n";

    expect(textBefore("one\nthree\n", readPatch(patch).groups.get("f.ts") ?? [])).toBe("one\ntwo\nthree\n");
  });

  it("is nothing when the file does not hold what the patch says it holds", () => {
    const groups =
      readPatch("--- a/f.ts\n+++ b/f.ts\n@@ -1,2 +1,2 @@\n one\n-two\n+2\n").groups.get("f.ts") ?? [];

    expect(textBefore("one\n2\n", groups)).toBe("one\ntwo\n");
    expect(textBefore("uno\n2\n", groups)).toBeUndefined();
    expect(textBefore("one\nzwei\n", groups)).toBeUndefined();
  });
});

describe("the rows of the tables of the sweep", () => {
  it("are those of every table of names under the folder of the tables, and of no other file", () => {
    const other = { file: FILE, name: "width", to: "widthOfText" };
    const root = project({
      [TABLE]: JSON.stringify({ prefixes: ["src/"], rows: [ROW] }),
      "tools/sweep/names/more.json": JSON.stringify({ prefixes: ["src/"], rows: [other] }),
      "tools/sweep/names/notes.md": "not a table\n",
    });

    expect(rowsOfTables(root).sort((one, two) => one.name.localeCompare(two.name))).toEqual([ROW, other]);
  });

  it("are none where there is no folder of tables", () => {
    expect(rowsOfTables(project({ [FILE]: "export const a = 1;\n" }))).toEqual([]);
  });
});

describe("the lines of a change left to try", () => {
  it("leave out a renamed line and a line that only lost its comment, and keep every other changed line", () => {
    const root = project({ [FILE]: AFTER, [TABLE]: JSON.stringify({ prefixes: ["src/"], rows: [ROW] }) });
    const { lines, proven } = leftToTry(root, readPatch(replacing(FILE, BEFORE, AFTER)), SETTINGS);

    expect(sorted(lines.get(FILE))).toEqual([4, 5, 6, 7]);
    expect(proven).toBe(3);
  });

  it("end the compiler they started to read the files", async () => {
    const root = project({ [FILE]: AFTER });
    leftToTry(root, readPatch(replacing(FILE, BEFORE, AFTER)), SETTINGS);

    while (anyChildLeftRunning()) await sleep(LITTLE_WHILE_MS);
    expect(anyChildLeftRunning()).toBe(false);
  });

  it("keep a renamed line that no table allows", () => {
    const root = project({ [FILE]: AFTER });
    const { lines, proven } = leftToTry(root, readPatch(replacing(FILE, BEFORE, AFTER)), SETTINGS);

    expect(sorted(lines.get(FILE))).toEqual([1, 4, 5, 6, 7]);
    expect(proven).toBe(2);
  });

  it("keep every line of a new file, of a file not tried, of a file gone, and of a patch of other text", () => {
    const test = "src/text.test.ts";
    const gone = "src/gone.ts";
    const stale = "src/stale.ts";
    const root = project({ [FILE]: AFTER, [test]: AFTER, [stale]: "export const a = 1;\n" });
    const added = `diff --git a/${FILE} b/${FILE}\nnew file mode 100644\n--- /dev/null\n+++ b/${FILE}\n@@ -0,0 +1,2 @@\n+export const a = 1;\n+export const b = 1;\n`;
    const patch = [
      added,
      replacing(test, AFTER, AFTER),
      replacing(gone, "export const a = 1;\n", "export const a = 1;\n"),
      replacing(stale, "export const a = 1;\n", "export const a = 2;\n"),
    ].join("");
    const read = readPatch(patch);
    const { lines, proven } = leftToTry(root, read, SETTINGS);

    expect(lines).toEqual(read.added);
    expect(proven).toBe(0);
  });
});
