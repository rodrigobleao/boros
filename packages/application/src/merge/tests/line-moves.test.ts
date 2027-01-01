import { describe, expect, it } from "vitest";
import { listHunksBetween, listLinesPossiblyRemoved, listMovesBetween } from "../line-moves.ts";

describe("the comparison of two lists of lines", () => {
  it("lists each line that was kept, removed or added, with where it stood on both sides", () => {
    expect(listMovesBetween(["a", "b", "c"], ["a", "x", "c", "y"])).toEqual([
      { kind: "kept", from: 0, to: 0 },
      { kind: "removed", from: 1, to: 1 },
      { kind: "added", from: 2, to: 1 },
      { kind: "kept", from: 2, to: 2 },
      { kind: "added", from: 3, to: 3 },
    ]);
    expect(listMovesBetween([], [])).toEqual([]);
  });

  it("keeps as many lines as can be kept", () => {
    const kept = listMovesBetween(["a", "b", "c", "d"], ["d", "b", "c", "a"]).filter(
      ({ kind }) => kind === "kept",
    );
    expect(kept).toEqual([
      { kind: "kept", from: 1, to: 1 },
      { kind: "kept", from: 2, to: 2 },
    ]);
  });

  it("puts the lines that changed with no kept line between them in one hunk", () => {
    expect(listHunksBetween(["a", "b", "c", "d"], ["x", "a", "y", "z", "d"])).toEqual([
      { from: 0, until: 0, added: ["x"] },
      { from: 1, until: 3, added: ["y", "z"] },
    ]);
    expect(listHunksBetween(["a", "b", "c"], ["a", "c", "x"])).toEqual([
      { from: 1, until: 2, added: [] },
      { from: 3, until: 3, added: ["x"] },
    ]);
    expect(listHunksBetween(["a", "b"], ["a", "b"])).toEqual([]);
  });

  it("names each line that may be the one removed, and every one of several equal lines", () => {
    expect(listLinesPossiblyRemoved(["a", "b", "c"], ["b", "x"])).toEqual([0, 2]);
    expect(listLinesPossiblyRemoved(["a", "b", "b", "c"], ["a", "b", "c"])).toEqual([1, 2]);
    expect(listLinesPossiblyRemoved(["a", "b"], ["b", "a"])).toEqual([0, 1]);
    expect(listLinesPossiblyRemoved(["a", "b"], ["x", "a", "a", "b", "y"])).toEqual([]);
  });
});
