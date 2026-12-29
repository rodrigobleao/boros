import { afterAll, describe, expect, it } from "vitest";
import { trying, value } from "../../testing/tried.ts";
import { MODULE } from "../mutant.ts";
import { spread } from "../mutants.ts";

const { tried, close } = trying();
afterAll(close);

describe("the wrong changes of a file", () => {
  const code = ["a();", "const x = f(", "  first,", "  second,", ");", "b();"].join("\n");

  it("are only the ones on the lines that were asked for", () => {
    expect(tried(code, [1]).map((mutant) => mutant.after)).toEqual([code.replace("a();", ";")]);
    expect(tried(code, [3, 5])).toEqual([]);
    expect(tried(code, [])).toEqual([]);
  });

  it("belong to the line of the part that is left out, not to the line where the cut starts", () => {
    const [handed] = tried(code, [4]);
    expect(handed).toMatchObject({ line: 4, kind: "argument", file: "src/x.ts" });
    expect(tried("const x = {\n  one: a,\n  two: b,\n};", [3]).map((mutant) => mutant.line)).toEqual([3]);
    // And to the line of a part that is not the last, whose cut ends on the line below.
    expect(tried("const x = {\n  one: a,\n  two: b,\n};", [2]).map((mutant) => mutant.line)).toEqual([2]);
    expect(tried("const x = [\n  one,\n  two,\n];", [2]).map((mutant) => mutant.shown)).toEqual([
      "`one` left out of the list",
    ]);
  });

  it("come in the order of the file", () => {
    const lines = tried("b(1, 2);\na(3, 4);").map((mutant) => `${mutant.line} ${mutant.kind}`);
    expect(lines).toEqual(["1 statement", "1 argument", "2 statement", "2 argument"]);
  });
});

describe("the kind of a wrong change", () => {
  it("is named for each way of being wrong", () => {
    const kindsOf = (code: string) => [...new Set(tried(code).map((mutant) => mutant.kind))];
    expect(kindsOf("const x = a ? 1 : 2;")).toEqual(["condition"]);
    expect(kindsOf("const x = a < b;")).toEqual(["comparison"]);
    expect(kindsOf("const x = a === b;")).toEqual(["comparison"]);
    expect(kindsOf("const x = a && b;")).toEqual(["logic"]);
    expect(kindsOf("const x = a ?? b;")).toEqual(["logic"]);
    expect(kindsOf("const x = a + b;")).toEqual(["arithmetic"]);
    expect(kindsOf("const x = !a;")).toEqual(["negation"]);
    expect(kindsOf("const x = true;")).toEqual(["boolean"]);
    expect(kindsOf("throw failure;")).toEqual(["statement"]);
    expect(kindsOf("const x = f(a, b);")).toEqual(["argument"]);
    expect(kindsOf("const x = { a };")).toEqual(["field"]);
    expect(kindsOf("const x = [a];")).toEqual(["element"]);
    expect(kindsOf("switch (a) {\n  case b:\n    return c;\n}")).toEqual(["case"]);
    expect(kindsOf("const s = z.string().min(a);")).toEqual(["schema"]);
    expect(kindsOf("const p = /^a/;")).toEqual(["pattern"]);
    expect(kindsOf("const p = q.some(r);")).toEqual(["call"]);
    expect(kindsOf("const p = q?.r;")).toEqual(["chain"]);
    expect(kindsOf("const p = -q;")).toEqual(["sign"]);
    expect(kindsOf("const p = q % r;")).toEqual(["arithmetic"]);
    expect(kindsOf('const x = "word";')).toEqual(["text"]);
  });
});

describe("the scope of a wrong change", () => {
  /** The scope of the one condition on each line of the code. */
  function scopes(code: string): Record<number, number> {
    return Object.fromEntries(tried(code).map((mutant) => [mutant.line, mutant.scope]));
  }

  it("is the file itself for code that runs when the file is loaded", () => {
    expect(scopes("const top = a ? 1 : 2;\nconst arrow = () => (a ? 1 : 2);")).toEqual({
      1: MODULE,
      2: MODULE,
    });
  });

  it("is not named by a function that is only declared, which has no body: the one that follows has it", () => {
    const code = [
      "function f(a: string): number;",
      "function f(a: unknown): number {",
      "  return a ? 1 : 2;",
      "}",
    ].join("\n");
    expect(scopes(code)).toEqual({ 3: code.indexOf("{") + 1 });
    // What has a body between braces and is no function names no scope either.
    expect(scopes("class C {\n  static {\n    C.ready = a ? 1 : 2;\n  }\n}")).toMatchObject({ 3: MODULE });
  });

  it("is the body of the function around it, named by the place right after its opening brace", () => {
    const code = [
      "function outer(p = a ? 1 : 2) {",
      "  const inner = () => (a ? 1 : 2);",
      "  function nested() {",
      "    return a ? 1 : 2;",
      "  }",
      "  return a ? 1 : 2;",
      "}",
      "const arrow = () => {",
      "  return a ? 1 : 2;",
      "};",
      "class C {",
      "  m() {",
      "    return a ? 1 : 2;",
      "  }",
      "}",
    ].join("\n");
    const outer = code.indexOf("{") + 1;
    const nested = code.indexOf("{", code.indexOf("nested")) + 1;
    const arrow = code.indexOf("{", code.indexOf("const arrow")) + 1;
    const method = code.indexOf("{", code.indexOf("m()")) + 1;
    // A value of a parameter and a function without braces belong to the function they are in.
    expect(scopes(code)).toEqual({ 1: outer, 2: outer, 4: nested, 6: outer, 9: arrow, 13: method });
  });
});

describe("what a wrong change is called", () => {
  it("says what was done to which code, in words", () => {
    const code = [
      "if (a > b) run(first, second);",
      'const o = { name: "The stream is missing.", done: !ok, list: [one], total: x ?? y };',
      `const short = \`Stream ${value("id")}\`;`,
    ].join("\n");
    expect(tried(code).map((mutant) => mutant.shown)).toEqual([
      "`a > b` taken as true",
      "`a > b` taken as false",
      "`a > b` with `>=` for `>`",
      "`run(first, second);` left out",
      "`second` not handed to `run`",
      '`name: "The stream is missing."` left out of the object',
      'the text "The stream is missing." cut to "is missing."',
      'the text "The stream is missing." cut to "The stream"',
      "`done: !ok` left out of the object",
      "`!ok` without the `!`",
      "`list: [one]` left out of the object",
      "`one` left out of the list",
      "`total: x ?? y` left out of the object",
      "`x ?? y` as `x`",
      'the text "Stream" emptied',
    ]);
    expect(tried("const x = { force: true };").map((mutant) => mutant.shown)).toEqual([
      "`force: true` left out of the object",
      "`force: true` with `false` for `true`",
    ]);
  });

  it("quotes long code on one line, and cuts it", () => {
    const long = `call(${"argument, ".repeat(12)}last);`;
    const [left] = tried(`if (a) {\n  ${long}\n}`, [2]);
    expect(left?.shown).toBe(
      "`call(argument, argument, argument, argument, argument, argument, ar...` left out",
    );
    const [spaced] = tried("const x = f(a,\n      b);", [2]);
    expect(spaced?.shown).toBe("`b` not handed to `f`");
  });
});

describe("a few of many", () => {
  const ten = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];

  it("are spread evenly over all of them, the same ones every time", () => {
    expect(spread(ten, 4)).toEqual([1, 3, 6, 8]);
    expect(spread(ten, 1)).toEqual([1]);
    expect(spread(ten, 0)).toEqual([]);
  });

  it("are all of them when there are no more than that", () => {
    expect(spread(ten, 10)).toEqual(ten);
    expect(spread(ten, 11)).toEqual(ten);
    expect(spread([], 3)).toEqual([]);
  });
});
