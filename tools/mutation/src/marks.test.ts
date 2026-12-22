import { describe, expect, it } from "vitest";
import { unobservableIn } from "./marks.ts";

describe("a line that says no test can see it go wrong", () => {
  it("is the line right below the comment that says so, with the reason that it gives", () => {
    const text = [
      "const timer = setTimeout(end, 1000);",
      "  // unobservable: the timer only keeps the program from ending late",
      "  clearTimeout(timer);",
      "done();",
    ].join("\n");
    expect(unobservableIn(text)).toEqual([
      { line: 3, reason: "the timer only keeps the program from ending late" },
    ]);
  });

  it("is the first line of code below, when the comment goes on over more lines", () => {
    const text = [
      "// unobservable: the timer only keeps the program",
      "// from ending late, and no test waits for that",
      "clearTimeout(timer);",
    ].join("\n");
    expect(unobservableIn(text)).toEqual([{ line: 3, reason: "the timer only keeps the program" }]);
  });

  it("is not marked by a comment that gives no reason worth the name", () => {
    expect(unobservableIn("// unobservable: \nclose();")).toEqual([]);
    expect(unobservableIn("// unobservable: because\nclose();")).toEqual([]);
    expect(unobservableIn("// unobservable: no reason\nclose();")).toEqual([]);
    expect(unobservableIn("// unobservable: a real reason\nclose();")).toEqual([
      { line: 2, reason: "a real reason" },
    ]);
  });

  it("is not marked by words that are no comment of their own, or by a comment that says something else", () => {
    expect(unobservableIn('const text = "// unobservable: it only looks like one";\nclose();')).toEqual([]);
    expect(unobservableIn("close(); // unobservable: said after the code\nopen();")).toEqual([]);
    expect(unobservableIn("// observable: it can be seen\nclose();")).toEqual([]);
    expect(unobservableIn("/* unobservable: another kind of comment */\nclose();")).toEqual([]);
    expect(unobservableIn("")).toEqual([]);
  });

  it("is each of them, when a file has several", () => {
    const text = [
      "// unobservable: one two three",
      "a();",
      "b();",
      "// unobservable: four five six",
      "c();",
    ].join("\n");
    expect(unobservableIn(text).map(({ line }) => line)).toEqual([2, 5]);
  });
});
