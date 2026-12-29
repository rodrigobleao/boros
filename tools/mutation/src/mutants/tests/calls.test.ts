import { afterAll, describe, expect, it } from "vitest";
import { trying } from "../../testing/tried.ts";

const { tried, after, close } = trying();
afterAll(close);

describe("a call that selects", () => {
  it("that filters is left out, so that every entry is kept", () => {
    expect(after("const open = streams.filter((stream) => stream.open).length;", "call")).toEqual([
      "const open = streams.length;",
    ]);
    expect(after("const open = streams?.filter(isOpen);", "call")).toEqual(["const open = streams;"]);
  });

  it("that asks of some entries asks of every one, and back", () => {
    expect(after("const judged = patterns.some(matches);", "call")).toEqual([
      "const judged = patterns.every(matches);",
    ]);
    expect(after("const judged = patterns.every(matches);", "call")).toEqual([
      "const judged = patterns.some(matches);",
    ]);
  });

  it("that takes the smaller of numbers takes the larger, and back, only when it is the one of Math", () => {
    expect(after("const count = Math.min(most, items.length);", "call")).toEqual([
      "const count = Math.max(most, items.length);",
    ]);
    expect(after("const count = Math.max(least, wanted);", "call")).toEqual([
      "const count = Math.min(least, wanted);",
    ]);
    expect(after("const count = range.min(a);", "call")).toEqual([]);
    expect(after("const count = range.max(a);", "call")).toEqual([]);
    expect(after("const count = this.Math.min(a);", "call")).toEqual([]);
  });

  it("is not any other call, nor a name that is not called", () => {
    expect(after("const all = streams.map(name);", "call")).toEqual([]);
    expect(after("const f = streams.filter;", "call")).toEqual([]);
    expect(after("const f = streams.some;", "call")).toEqual([]);
    expect(after("const all = filter(streams);", "call")).toEqual([]);
  });

  it("is said in words, on the line of the call", () => {
    const code = "const open = streams\n  .filter(isOpen)\n  .some(isLate);\nconst most = Math.max(a, b);";
    expect(
      tried(code)
        .filter(({ kind }) => kind === "call")
        .map(({ line, shown }) => `${line} ${shown}`),
    ).toEqual([
      "2 `.filter(isOpen)` left out",
      "3 `streams .filter(isOpen) .some(isLate)` with `every` for `some`",
      "4 `Math.max(a, b)` with `min` for `max`",
    ]);
  });
});

describe("an optional chain", () => {
  it("is made plain, whether it reads a name, an entry or calls", () => {
    expect(after("const at = state.record?.address;", "chain")).toEqual(["const at = state.record.address;"]);
    expect(after("const first = list?.[0];", "chain")).toEqual(["const first = list[0];"]);
    expect(after("const done = finish?.();", "chain")).toEqual(["const done = finish();"]);
  });

  it("is said in words, on the line of the `?.`", () => {
    const code = "const at = state\n  .record?.address;";
    expect(tried(code).map(({ line, kind, shown }) => `${line} ${kind} ${shown}`)).toEqual([
      "2 chain `state .record?.address` as if `state .record` were always there",
    ]);
  });
});
