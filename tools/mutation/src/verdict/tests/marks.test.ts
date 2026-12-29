import { describe, expect, it } from "vitest";
import { KINDS, unobservableIn } from "../marks.ts";

describe("a line that says no test can see it go wrong", () => {
  it("is the line right below the comment that says so, with its kind and the reason that it gives", () => {
    const text = [
      "const timer = setTimeout(end, 1000);",
      "  // unobservable: duration: the timer only keeps the program from ending late",
      "  clearTimeout(timer);",
      "done();",
    ].join("\n");
    expect(unobservableIn(text)).toEqual([
      { line: 3, reason: "duration: the timer only keeps the program from ending late", kind: "duration" },
    ]);
  });

  it("is the first line of code below, when the comment goes on over more lines", () => {
    const text = [
      "// unobservable: duration: the timer only keeps the program",
      "// from ending late, and no test waits for that",
      "clearTimeout(timer);",
    ].join("\n");
    expect(unobservableIn(text)).toEqual([
      { line: 3, reason: "duration: the timer only keeps the program", kind: "duration" },
    ]);
  });

  it("names one of five kinds, and no other", () => {
    expect(KINDS).toEqual(["quiet", "encoding", "duration", "order", "fence"]);
    for (const kind of KINDS) {
      expect(unobservableIn(`// unobservable: ${kind}: one two three\nclose();`)).toEqual([
        { line: 2, reason: `${kind}: one two three`, kind },
      ]);
    }
  });

  it("names no kind when it gives none, one that is not on the list, or one that is not followed by its reason", () => {
    for (const reason of [
      "the reason names no kind",
      "types: only the types need it",
      "Quiet: a kind is written in small letters",
      "quiet:the reason starts right after the kind",
      "because",
      "a reason that only mentions fence: on its way",
    ]) {
      expect(unobservableIn(`// unobservable: ${reason}\nclose();`)).toEqual([
        { line: 2, reason, kind: undefined },
      ]);
    }
  });

  it("marks nothing when it names its kind and gives no reason worth the name", () => {
    expect(unobservableIn("// unobservable: \nclose();")).toEqual([]);
    expect(unobservableIn("// unobservable: quiet: \nclose();")).toEqual([]);
    expect(unobservableIn("// unobservable: quiet: because\nclose();")).toEqual([]);
    expect(unobservableIn("// unobservable: quiet: no reason\nclose();")).toEqual([]);
    expect(unobservableIn("// unobservable: quiet:  two words  \nclose();")).toEqual([]);
    expect(unobservableIn("// unobservable: quiet: a real reason  \nclose();")).toEqual([
      { line: 2, reason: "quiet: a real reason", kind: "quiet" },
    ]);
  });

  it("is not marked by words that are no comment of their own, or by a comment that says something else", () => {
    expect(
      unobservableIn('const text = "// unobservable: quiet: it only looks like one";\nclose();'),
    ).toEqual([]);
    expect(unobservableIn("close(); // unobservable: quiet: said after the code\nopen();")).toEqual([]);
    expect(unobservableIn("// observable: quiet: it can be seen\nclose();")).toEqual([]);
    expect(unobservableIn("/* unobservable: quiet: another kind of comment */\nclose();")).toEqual([]);
    expect(unobservableIn("")).toEqual([]);
  });

  it("is each of them, when a file has several", () => {
    const text = [
      "// unobservable: order: one two three",
      "a();",
      "b();",
      "// unobservable: fence: four five six",
      "c();",
    ].join("\n");
    expect(unobservableIn(text).map(({ line }) => line)).toEqual([2, 5]);
  });
});
