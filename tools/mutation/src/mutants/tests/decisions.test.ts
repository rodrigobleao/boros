import { afterAll, describe, expect, it } from "vitest";
import { trying, value } from "../../testing/tried.ts";

const { tried, after, close } = trying();
afterAll(close);

describe("a condition", () => {
  it("is taken as always true and as always false, where the program decides by it", () => {
    expect(after("if (a) b();", "condition")).toEqual(["if (true) b();", "if (false) b();"]);
    expect(after("const c = a ? 1 : 2;")).toEqual(["const c = true ? 1 : 2;", "const c = false ? 1 : 2;"]);
  });

  it("of a loop is only taken as false: one that is always true never ends", () => {
    expect(after("while (a) b();", "condition")).toEqual(["while (false) b();"]);
    expect(after("for (let i = 0; a; i++) b();", "condition")).toEqual(["for (let i = 0; false; i++) b();"]);
    expect(after("do b(); while (a);", "condition")).toEqual(["do b(); while (false);"]);
    expect(after("for (;;) b();", "condition")).toEqual([]);
  });

  it("that is already a plain yes or no is not taken as anything", () => {
    expect(after("if (true) b();", "condition")).toEqual([]);
  });
});

describe("a sign between two values", () => {
  it("moves a limit by one, each of the four ways", () => {
    expect(after("const x = a < b;", "comparison")).toEqual(["const x = a <= b;"]);
    expect(after("const x = a <= b;", "comparison")).toEqual(["const x = a < b;"]);
    expect(after("const x = a > b;", "comparison")).toEqual(["const x = a >= b;"]);
    expect(after("const x = a >= b;", "comparison")).toEqual(["const x = a > b;"]);
  });

  it("turns the same into different and back", () => {
    expect(after("const x = a === b;", "comparison")).toEqual(["const x = a !== b;"]);
    expect(after("const x = a !== b;", "comparison")).toEqual(["const x = a === b;"]);
    expect(after("const x = a == b;", "comparison")).toEqual(["const x = a != b;"]);
    expect(after("const x = a != b;", "comparison")).toEqual(["const x = a == b;"]);
  });

  it("is left alone when same-or-different is the whole condition, which is tried as true and as false already", () => {
    expect(after("if (a === b) c();", "comparison")).toEqual([]);
    expect(after("const d = a !== b ? 1 : 2;", "comparison")).toEqual([]);
    // A limit is another matter: always true and always false do not move it by one.
    expect(after("if (a < b) c();", "comparison")).toEqual(["if (a <= b) c();"]);
    // And so is a comparison that is only a part of the condition.
    expect(after("if (a === b && c) d();", "comparison")).toEqual(["if (a !== b && c) d();"]);
  });

  it("takes one of two for both, and both for one of two", () => {
    expect(after("const x = a && b;")).toEqual(["const x = a || b;"]);
    expect(after("const x = a || b;")).toEqual(["const x = a && b;"]);
  });

  it("leaves out the value that stands in for a missing one", () => {
    expect(after("const x = a ?? b;")).toEqual(["const x = a;"]);
    expect(after('const x = a ?? "none";', "logic")).toEqual(["const x = a;"]);
  });

  it("leaves out a stand-in that is empty as well: a test may make the value missing", () => {
    for (const empty of ['""', "''", "``", "0", "[]", "{}", "{ }", "undefined", "null", "false"]) {
      expect(after(`const x = a ?? ${empty};`, "logic")).toEqual(["const x = a;"]);
    }
  });

  it("takes more for less, in sums and products and where a value is changed in place", () => {
    expect(after("const x = a + b;")).toEqual(["const x = a - b;"]);
    expect(after("const x = a - b;")).toEqual(["const x = a + b;"]);
    expect(after("const x = a * b;")).toEqual(["const x = a / b;"]);
    expect(after("const x = a / b;")).toEqual(["const x = a * b;"]);
    expect(after("x += 1;", "arithmetic")).toEqual(["x -= 1;"]);
    expect(after("x -= 1;", "arithmetic")).toEqual(["x += 1;"]);
    expect(after("const x = a % b;")).toEqual(["const x = a * b;"]);
  });

  it("leaves the plus that joins pieces of text, on either side", () => {
    expect(after('const x = "a" + b;', "arithmetic")).toEqual([]);
    expect(after("const x = b + `a`;", "arithmetic")).toEqual([]);
    expect(after(`const x = b + \`a ${value("c")}\`;`, "arithmetic")).toEqual([]);
  });
});

describe("a not", () => {
  it("is left out", () => {
    expect(after("const x = !a;")).toEqual(["const x = a;"]);
  });

  it("stays when it is the whole condition, which is tried as true and as false already", () => {
    expect(after("if (!a) b();", "negation")).toEqual([]);
    expect(after("const x = !a ? 1 : 2;", "negation")).toEqual([]);
    expect(after("if (!a && b) c();", "negation")).toEqual(["if (a && b) c();"]);
  });

  it("is left alone by the sign that turns a value", () => {
    expect(after("const x = ~a;")).toEqual([]);
  });
});

describe("a sign before a value", () => {
  it("is turned", () => {
    expect(after("const last = events.at(-1);")).toEqual(["const last = events.at(+1);"]);
    expect(after("const x = +a;")).toEqual(["const x = -a;"]);
    expect(after("const x = -a * b;")).toEqual(["const x = +a * b;", "const x = -a / b;"]);
    expect(after("const x = !-a;")).toEqual(["const x = -a;", "const x = !+a;"]);
  });

  it("is not the first of an increment", () => {
    expect(after("const x = ++a;")).toEqual([]);
    expect(after("const x = --a;")).toEqual([]);
  });

  it("is said in words, on its line", () => {
    expect(
      tried("const a = b;\nconst x = -c;", [2]).map(({ line, kind, shown }) => `${line} ${kind} ${shown}`),
    ).toEqual(["2 sign `-c` with `+` for `-`"]);
  });
});

describe("a yes or a no", () => {
  it("is turned into the other", () => {
    expect(after("const x = true;")).toEqual(["const x = false;"]);
    expect(after("const x = false;")).toEqual(["const x = true;"]);
  });
});
