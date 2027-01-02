import { describe, expect, it } from "vitest";
import { describePlaceOfFiles, followMovedFilesToToday } from "../moved-files.ts";

const isInOldFolder = (path: string) => path.startsWith("old/");

describe("the files that once matched a pattern, followed to the trunk of today", () => {
  it.each([
    {
      what: "one that moved",
      moves: [{ from: "old/a.ts", to: "new/a.ts" }],
      today: ["new/a.ts"],
      found: ["new/a.ts"],
    },
    {
      what: "one that moved twice, at its last place and not at the one between, where another file is today",
      moves: [
        { from: "old/a.ts", to: "halfway/a.ts" },
        { from: "halfway/a.ts", to: "new/a.ts" },
      ],
      today: ["halfway/a.ts", "new/a.ts"],
      found: ["new/a.ts"],
    },
    {
      what: "one that moved inside the pattern before it left it",
      moves: [
        { from: "old/a.ts", to: "old/b.ts" },
        { from: "old/b.ts", to: "new/b.ts" },
      ],
      today: ["new/b.ts"],
      found: ["new/b.ts"],
    },
    {
      what: "one that came into the pattern from elsewhere and left it again",
      moves: [
        { from: "first/a.ts", to: "old/a.ts" },
        { from: "old/a.ts", to: "new/a.ts" },
      ],
      today: ["new/a.ts"],
      found: ["new/a.ts"],
    },
    {
      what: "none that moved and was removed after that",
      moves: [{ from: "old/a.ts", to: "new/a.ts" }],
      today: ["new/b.ts"],
      found: [],
    },
    {
      what: "none of the files that moved and never matched",
      moves: [
        { from: "other/a.ts", to: "new/a.ts" },
        { from: "new/b.ts", to: "new/c.ts" },
      ],
      today: ["new/a.ts", "new/c.ts"],
      found: [],
    },
    {
      what: "none that only came into the pattern and was removed there",
      moves: [{ from: "first/a.ts", to: "old/a.ts" }],
      today: ["first/b.ts"],
      found: [],
    },
    {
      what: "every one of several, in the order of the trunk",
      moves: [
        { from: "old/b.ts", to: "z/b.ts" },
        { from: "old/a.ts", to: "a/a.ts" },
        { from: "z/b.ts", to: "b/b.ts" },
      ],
      today: ["README.md", "a/a.ts", "b/b.ts"],
      found: ["a/a.ts", "b/b.ts"],
    },
  ])("are $what", ({ moves, today, found }) => {
    expect(followMovedFilesToToday(isInOldFolder, moves, today)).toEqual(found);
  });
});

describe("the place of files, in few words", () => {
  it.each([
    { paths: ["new/a.ts"], place: { kind: "files", named: ["new/a.ts"], more: 0 } },
    {
      paths: ["new/a.ts", "new/b.ts", "new/c.ts"],
      place: { kind: "files", named: ["new/a.ts", "new/b.ts", "new/c.ts"], more: 0 },
    },
    { paths: ["new/a.ts", "new/b.ts", "new/c.ts", "new/d.ts"], place: { kind: "folder", folder: "new" } },
    {
      paths: ["new/x/a.ts", "new/x/deep/b.ts", "new/y/c.ts", "new/y/x/d.ts"],
      place: { kind: "folder", folder: "new" },
    },
    {
      paths: ["new/x/a.ts", "new/x/b.ts", "new/x/c.ts", "new/x/y/d.ts"],
      place: { kind: "folder", folder: "new/x" },
    },
    {
      paths: ["new/a.ts", "new/b.ts", "newer/c.ts", "newer/d.ts", "newer/e.ts"],
      place: { kind: "files", named: ["new/a.ts", "new/b.ts", "newer/c.ts"], more: 2 },
    },
    {
      paths: ["a.ts", "b.ts", "c.ts", "d.ts"],
      place: { kind: "files", named: ["a.ts", "b.ts", "c.ts"], more: 1 },
    },
  ])("of $paths is $place", ({ paths, place }) => {
    expect(describePlaceOfFiles(paths)).toEqual(place);
  });

  it("is none for no file", () => {
    expect(describePlaceOfFiles([])).toBeUndefined();
  });
});
