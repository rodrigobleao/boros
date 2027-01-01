import { describe, expect, it } from "vitest";
import { isWhatGitWrote, type PartOfFile } from "../clash-places.ts";

const PARTS: readonly PartOfFile[] = [
  { kind: "settled", lines: ["a\n"] },
  { kind: "stopped", place: { base: ["b\n"], trunk: ["T\n", "b\n"], stream: ["b\n", "S"] } },
];
const WRITTEN = [
  "a\n",
  "<<<<<<< trunk\n",
  "T\n",
  "b\n",
  "||||||| base\n",
  "b\n",
  "=======\n",
  "b\n",
  "S\n",
  ">>>>>>> stream\n",
];

describe("the places found in the versions of a file", () => {
  it("are those where git stopped when it wrote the same lines, with its marks between them", () => {
    expect(isWhatGitWrote(PARTS, WRITTEN)).toBe(true);
  });

  it("are not when any one line or mark that git wrote is another, or missing, or one more", () => {
    for (const index of WRITTEN.keys()) {
      expect(isWhatGitWrote(PARTS, WRITTEN.with(index, "other\n"))).toBe(false);
      expect(isWhatGitWrote(PARTS, WRITTEN.toSpliced(index, 1))).toBe(false);
      expect(isWhatGitWrote(PARTS, WRITTEN.toSpliced(index, 0, "other\n"))).toBe(false);
    }
    expect(isWhatGitWrote(PARTS, [...WRITTEN, "other\n"])).toBe(false);
  });

  it("are not when a mark is shorter than those of git", () => {
    const marks = [...WRITTEN.entries()].filter(([, line]) => /^[<|=>]{7}/.test(line));
    expect(marks.length).toBe(4);
    for (const [index, line] of marks) {
      expect(isWhatGitWrote(PARTS, WRITTEN.with(index, line.slice(1)))).toBe(false);
    }
  });
});
