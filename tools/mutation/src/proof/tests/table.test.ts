import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { describeRow, holderAfterTable, parseTableOfNames, readTableOfNames } from "../table.ts";

const ROW = { file: "packages/a/src/text.ts", name: "clip", to: "cutTextToWidth" };

describe("a table of names", () => {
  it("is read from a file of JSON with its prefixes and its rows", () => {
    const folder = mkdtempSync(join(tmpdir(), "boros-mutation-table-"));
    try {
      writeFileSync(join(folder, "table.json"), JSON.stringify({ prefixes: ["packages/a/"], rows: [ROW] }));
      expect(readTableOfNames(join(folder, "table.json"))).toEqual({
        prefixes: ["packages/a/"],
        rows: [ROW],
      });
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it.each([
    ["no prefix", { prefixes: [], rows: [] }],
    ["an empty prefix", { prefixes: [""], rows: [] }],
    ["a key it does not know", { prefixes: ["packages/a/"], rows: [], notes: "" }],
    [
      "a row with a key it does not know",
      { prefixes: ["packages/a/"], rows: [{ ...ROW, kind: "function" }] },
    ],
    ["a row that gives the name it renames", { prefixes: ["packages/a/"], rows: [{ ...ROW, to: "clip" }] }],
    [
      "a row whose new name is no name of code",
      { prefixes: ["packages/a/"], rows: [{ ...ROW, to: "cut text" }] },
    ],
    [
      "a row whose old name is no name of code",
      { prefixes: ["packages/a/"], rows: [{ ...ROW, name: "1clip" }] },
    ],
    ["a row held by no name of code", { prefixes: ["packages/a/"], rows: [{ ...ROW, within: "a.b" }] }],
    ["a row with no file", { prefixes: ["packages/a/"], rows: [{ ...ROW, file: "" }] }],
  ])("is refused with %s", (_which, table) => {
    expect(() => parseTableOfNames(JSON.stringify(table))).toThrow();
  });

  it("says why it refuses a row that gives the name it renames", () => {
    const table = { prefixes: ["packages/a/"], rows: [{ ...ROW, to: "clip" }] };

    expect(() => parseTableOfNames(JSON.stringify(table))).toThrow(
      /"message": "A row gives a name other than the one it renames\."/,
    );
  });

  it("takes names of code with capitals, digits, underscores and dollars", () => {
    const row = { ...ROW, name: "$clip_2", within: "_Gate", to: "cutTextToWidth2" };

    expect(parseTableOfNames(JSON.stringify({ prefixes: ["packages/a/"], rows: [row] })).rows).toEqual([row]);
  });
});

describe("a row of a table", () => {
  it("is described by its file, its name, what holds it and its new name", () => {
    expect(describeRow(ROW)).toBe("packages/a/src/text.ts: clip to cutTextToWidth");
    expect(describeRow({ ...ROW, name: "at", within: "clip", to: "widthOfCut" })).toBe(
      "packages/a/src/text.ts: at in clip to widthOfCut",
    );
  });

  it("is held, after the table, by the new name of what holds it when a row of the same file renames that", () => {
    const parameter = { ...ROW, name: "at", within: "clip", to: "widthOfCut" };
    const elsewhere = { ...ROW, file: "packages/b/src/use.ts", to: "cutText" };

    expect(holderAfterTable(parameter, [elsewhere, ROW, parameter])).toBe("cutTextToWidth");
    expect(holderAfterTable(parameter, [elsewhere, parameter])).toBe("clip");
    expect(holderAfterTable(ROW, [ROW])).toBeUndefined();
  });
});
