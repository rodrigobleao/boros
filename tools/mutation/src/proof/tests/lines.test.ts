import { afterAll, describe, expect, it } from "vitest";
import { Reader } from "../../mutants/source.ts";
import { type FileOfChange, linesBeyondProof } from "../lines.ts";
import type { RowOfTable } from "../table.ts";

const reader = new Reader();
afterAll(() => reader.close());

const FILE = "packages/a/src/text.ts";
const OTHER_FILE = "packages/b/src/use.ts";

const ROW: RowOfTable = { file: FILE, name: "clip", to: "cutTextToWidth" };

const BEFORE = `export function clip(text: string): string {
  return text.slice(0, 3);
}
export const shown = clip("abc");
`;

const RENAMED = BEFORE.replaceAll("clip", "cutTextToWidth");

function linesBeyond(
  before: string,
  after: string,
  rows: readonly RowOfTable[],
  more: readonly FileOfChange[] = [],
): number[] {
  const beyond = linesBeyondProof(reader, [{ path: FILE, before, after }, ...more], rows);
  return [...(beyond.get(FILE) ?? [])].sort((one, other) => one - other);
}

describe("the lines of a change that the proof of a sweep does not cover", () => {
  it("leave out a line whose only change is a rename that a row of a table allows", () => {
    expect(linesBeyond(BEFORE, RENAMED, [ROW])).toEqual([]);
  });

  it("hold a renamed line that also changed otherwise, and no other renamed line", () => {
    const after = RENAMED.replace('cutTextToWidth("abc")', 'cutTextToWidth("abcd")');

    expect(linesBeyond(BEFORE, after, [ROW])).toEqual([4]);
  });

  it("leave out a line whose only change is a comment taken out, or its layout", () => {
    const commented = `// Cuts the text.
export function clip(text: string): string {
  return text.slice(0, 3); // three is enough
}
export const shown = clip(
  "abc",
);
`;
    const after =
      'export function clip(text: string): string {\n  return text.slice(0, 3);\n}\nexport const shown = clip("abc");\n';

    expect(linesBeyond(commented, after, [])).toEqual([]);
  });

  it("hold a line that holds only a comment, and not a line of code or of a text that holds one", () => {
    const after = `// Cuts the text.
export function clip(text: string): string {
  /* to three */ return text.slice(0, 3);
}
export const shown = clip(\`abc
// not a comment\`); /* nor here */
/*
 * Shown to nobody.
 */
`;

    expect(linesBeyond(BEFORE, after, [])).toEqual([1, 5, 6, 7, 8, 9]);
    expect(linesBeyond(BEFORE, `// Cuts the text.\n${BEFORE}`, [])).toEqual([1]);
    expect(linesBeyond(BEFORE, `${BEFORE}// shown to nobody`, [])).toEqual([5]);
  });

  it("hold a comment alone on a line that starts with spaces, and not a line that holds only spaces", () => {
    const indented = BEFORE.replace("  return", "  // three is enough\n  return");

    expect(linesBeyond(BEFORE, indented, [])).toEqual([2]);
    expect(linesBeyond(BEFORE, BEFORE.replace("}\n", "}\n  \n"), [])).toEqual([]);
  });

  it("hold a renamed line when no row of a table allows that rename", () => {
    expect(linesBeyond(BEFORE, RENAMED, [])).toEqual([1, 4]);
    expect(linesBeyond(BEFORE, RENAMED, [{ ...ROW, to: "cutText" }])).toEqual([1, 4]);
  });

  it("hold a rename whose row is of a file that the change does not hold", () => {
    expect(linesBeyond(BEFORE, RENAMED, [{ ...ROW, file: OTHER_FILE }])).toEqual([1, 4]);
  });

  it("hold a rename whose row names no declaration, or more than one", () => {
    expect(linesBeyond(BEFORE, RENAMED, [{ ...ROW, within: "shown" }])).toEqual([1, 4]);
    const twice = `export function clip(text: string): string;\n${BEFORE}`;

    expect(linesBeyond(twice, twice.replaceAll("clip", "cutTextToWidth"), [ROW])).toEqual([1, 2, 5]);
  });

  it("hold a rename to a name that one of the files already held, which a use could reach", () => {
    const holding = {
      path: OTHER_FILE,
      before: "export const cutTextToWidth = 1;\n",
      after: "export const cutTextToWidth = 1;\n",
    };

    expect(linesBeyond(BEFORE, RENAMED, [ROW], [holding])).toEqual([1, 4]);
  });

  it("leave out a rename to a name that one of the files held only as a text, which no use reaches", () => {
    const holding = {
      path: OTHER_FILE,
      before: 'export const label = "cutTextToWidth";\n',
      after: 'export const label = "cutTextToWidth";\n',
    };

    expect(linesBeyond(BEFORE, RENAMED, [ROW], [holding])).toEqual([]);
  });

  it("leave out the rename of a method that a row allows", () => {
    const method = "export class Gate {\n  open(): number {\n    return 1;\n  }\n}\nnew Gate().open();\n";
    const renamed = method.replaceAll("open", "openGate");

    expect(
      linesBeyond(method, renamed, [{ file: FILE, name: "open", within: "Gate", to: "openGate" }]),
    ).toEqual([]);
  });

  it("hold every line of a difference that spans several lines", () => {
    const list = "export const sizes = [\n  1,\n  2,\n];\nexport const kept = 3;\n";
    const record = "export const sizes = {\n  one: 1,\n  two: 2,\n};\nexport const kept = 3;\n";

    expect(linesBeyond(list, record, [])).toEqual([1, 2, 3, 4]);
  });

  it("are told for every file of the change", () => {
    const use = { path: OTHER_FILE, before: "export const two = 2;\n", after: "export const two = 3;\n" };

    expect(linesBeyondProof(reader, [{ path: FILE, before: BEFORE, after: RENAMED }, use], [ROW])).toEqual(
      new Map([
        [FILE, new Set()],
        [OTHER_FILE, new Set([1])],
      ]),
    );
  });
});
