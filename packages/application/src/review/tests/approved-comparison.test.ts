import { describe, expect, it } from "vitest";
import {
  type ChangeBesideLines,
  compareChangeWithApproved,
  type FileOfChange,
} from "../approved-comparison.ts";

const ENOUGH_CHARS = 10_000;
const WITH_LINE_END = { lacksEndOfLastLine: false };

function fileOf(path: string, rows: readonly string[], more: Partial<FileOfChange> = {}): FileOfChange {
  const lines = rows.map((row) => ({
    change: row.startsWith("+") ? ("added" as const) : ("removed" as const),
    text: row.slice(1),
  }));
  return { path, lines, canBeShownAsLines: true, besideLines: WITH_LINE_END, ...more };
}

function tellDifference(approved: readonly FileOfChange[], present: readonly FileOfChange[]) {
  const compared = compareChangeWithApproved(approved, present, ENOUGH_CHARS);
  if (compared.kind === "same") return "same";
  return compared.files.map(({ path, lines, differsBesideLines }) => ({
    path,
    lines: lines.map(({ side, change, text }) => `${side} ${change} ${text}`),
    differsBesideLines,
  }));
}

describe("a change compared with the approved one", () => {
  it("is the same when its files add and take away the same lines, whatever their order among the two kinds", () => {
    const approved = [fileOf("a", ["-old", "-older", "+new", "+newer"]), fileOf("b", ["+b"])];
    const present = [fileOf("b", ["+b"]), fileOf("a", ["-old", "+new", "-older", "+newer"])];

    expect(tellDifference(approved, present)).toBe("same");
    expect(tellDifference([], [])).toBe("same");
  });

  it("tells a line that one side repeats more often, once for each time that the other lacks it", () => {
    const [twice, once] = [fileOf("a", ["+x", "+y", "+x"]), fileOf("a", ["+x", "+y"])];
    const told = (side: string) => [{ path: "a", lines: [`${side} added x`], differsBesideLines: false }];

    expect(tellDifference([twice], [once])).toEqual(told("approved"));
    expect(tellDifference([once], [twice])).toEqual(told("present"));
    expect(tellDifference([twice], [twice])).toBe("same");
  });

  it("tells a line that one side adds and the other takes away, on both sides", () => {
    expect(tellDifference([fileOf("a", ["+x"])], [fileOf("a", ["-x"])])).toEqual([
      { path: "a", lines: ["approved added x", "present removed x"], differsBesideLines: false },
    ]);
  });

  it("does not take a line of one file for the same line of another, and orders the files by path", () => {
    expect(tellDifference([fileOf("b", ["+x"])], [fileOf("a", ["+x"])])).toEqual([
      { path: "a", lines: ["present added x"], differsBesideLines: false },
      { path: "b", lines: ["approved added x"], differsBesideLines: false },
    ]);
  });

  it.each([
    ["added", ["+x", "+xx"], ["+xx", "+x"]],
    ["removed", ["-x", "-xx"], ["-xx", "-x"]],
  ] as const)(
    "names a file whose %s lines are the same in another order, which no line shows",
    (_change, approved, present) => {
      expect(tellDifference([fileOf("a", approved)], [fileOf("a", present)])).toEqual([
        { path: "a", lines: [], differsBesideLines: true },
      ]);
    },
  );

  it("names a file that only one side changes and whose change has no lines", () => {
    const named = [{ path: "a", lines: [], differsBesideLines: true }];

    expect(tellDifference([fileOf("a", [])], [])).toEqual(named);
    expect(tellDifference([], [fileOf("a", [])])).toEqual(named);
    expect(tellDifference([fileOf("a", [])], [fileOf("a", [])])).toBe("same");
  });

  it.each<ChangeBesideLines>([
    { ...WITH_LINE_END, newMode: "100755" },
    { ...WITH_LINE_END, pathBefore: "b" },
    { lacksEndOfLastLine: true },
  ])(
    "says of a file that differs in %o that it differs beside its lines, with the lines that differ too",
    (besideLines) => {
      const approved = [fileOf("a", ["-x"], { besideLines })];

      expect(tellDifference(approved, [fileOf("a", ["-x"])])).toEqual([
        { path: "a", lines: [], differsBesideLines: true },
      ]);
      expect(tellDifference(approved, [fileOf("a", ["-x", "-y"])])).toEqual([
        { path: "a", lines: ["present removed y"], differsBesideLines: true },
      ]);
      expect(tellDifference(approved, approved)).toBe("same");
    },
  );

  it("names a file that cannot be shown as lines on either side, only when its change differs", () => {
    const noText = { canBeShownAsLines: false };
    const named = [{ path: "a", lines: [], differsBesideLines: true }];

    expect(tellDifference([fileOf("a", ["+x"], noText)], [fileOf("a", ["+y"])])).toEqual(named);
    expect(tellDifference([fileOf("a", ["+x"])], [fileOf("a", ["+y"], noText)])).toEqual(named);
    expect(tellDifference([fileOf("a", ["+x"], noText)], [fileOf("a", ["+x"], noText)])).toBe("same");
  });
});

describe("a comparison cut to the characters it may have", () => {
  const LINE_CHARS = "present".length + "added".length + 1;
  const files = [fileOf("long-name", ["+x"]), fileOf("s", ["+y", "+z"])];
  const cutTo = (maxChars: number) => compareChangeWithApproved([], files, maxChars);
  const lineOf = (text: string) => ({ side: "present", change: "added", text });

  it("names a later file that fits when an earlier name does not", () => {
    expect(cutTo("s".length)).toEqual({
      kind: "different",
      files: [{ path: "s", lines: [], hasLinesLeftOut: true, differsBesideLines: false }],
      isCut: true,
    });
  });

  it("is cut when a file is not named, though every line of the named ones is there", () => {
    const [named, unnamed] = [fileOf("s", ["+y"]), fileOf("t".repeat(ENOUGH_CHARS), [])];

    expect(compareChangeWithApproved([], [named, unnamed], ENOUGH_CHARS)).toEqual({
      kind: "different",
      files: [{ path: "s", lines: [lineOf("y")], hasLinesLeftOut: false, differsBesideLines: false }],
      isCut: true,
    });
  });

  it("names every file before it shows a line of any, and counts the side and the change of each line", () => {
    const names = "long-name".length + "s".length;
    const shownIn = (maxChars: number) => {
      const compared = cutTo(maxChars);
      return compared.kind === "same" ? [] : compared.files.map(({ lines }) => lines.length);
    };

    expect(shownIn(names + LINE_CHARS - 1)).toEqual([0, 0]);
    expect(shownIn(names + LINE_CHARS)).toEqual([1, 0]);
    expect(shownIn(names + 2 * LINE_CHARS)).toEqual([1, 1]);
    expect(shownIn(names + 3 * LINE_CHARS)).toEqual([1, 2]);
    expect(cutTo(names + 3 * LINE_CHARS)).toMatchObject({ isCut: false });
    expect(cutTo(names + 3 * LINE_CHARS - 1)).toMatchObject({ isCut: true });
  });
});
