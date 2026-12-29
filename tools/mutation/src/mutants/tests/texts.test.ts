import { afterAll, describe, expect, it } from "vitest";
import { trying, value } from "../../testing/tried.ts";

const { tried, after, close } = trying();
afterAll(close);

describe("a text", () => {
  it("of one word is emptied", () => {
    expect(after('const x = "merged";')).toEqual(['const x = "";']);
    expect(after("const x = `merged`;")).toEqual(["const x = ``;"]);
  });

  it("of more words is cut in two, and each half is tried without the other", () => {
    expect(after('const x = "The stream is missing.";')).toEqual([
      'const x = "is missing.";',
      'const x = "The stream";',
    ]);
    expect(after('const x = "one two three";')).toEqual(['const x = "three";', 'const x = "one two";']);
  });

  it("with values in it is tried one stretch at a time, around the values", () => {
    const code = `const x = \`Stream ${value("name")} is parked. Cost: ${value("cost")} in all\`;`;
    expect(after(code)).toEqual([
      `const x = \`${value("name")} is parked. Cost: ${value("cost")} in all\`;`,
      `const x = \`Stream ${value("name")}Cost: ${value("cost")} in all\`;`,
      `const x = \`Stream ${value("name")} is parked.${value("cost")} in all\`;`,
      `const x = \`Stream ${value("name")} is parked. Cost: ${value("cost")}all\`;`,
      `const x = \`Stream ${value("name")} is parked. Cost: ${value("cost")} in\`;`,
    ]);
  });

  it("is not cut where only marks would go, and not tried when it holds only spaces or nothing", () => {
    expect(after('const x = ". Cost:";')).toEqual(['const x = ".";']);
    expect(after('const x = "";')).toEqual([]);
    expect(after('const x = "   ";')).toEqual([]);
    // One letter is enough for it to say something.
    expect(after('const x = "a,";')).toEqual(['const x = "";']);
  });

  it("of marks only is emptied whole, also between the values of a text", () => {
    expect(after('const x = ", ";')).toEqual(['const x = "";']);
    expect(after('const parts = path.split("/");')).toEqual(['const parts = path.split("");']);
    expect(
      tried('const a = b;\nconst parts = path.split("/");', [2]).map(({ line, kind }) => `${line} ${kind}`),
    ).toEqual(["2 text"]);
    expect(tried(`const x = \`${value("a")}, ${value("b")}!\`;`).map((mutant) => mutant.shown)).toEqual([
      'the text "," emptied',
      'the text "!" emptied',
    ]);
    expect(after(`const x = \`${value("a")}, ${value("b")}!\`;`)).toEqual([
      `const x = \`${value("a")}${value("b")}!\`;`,
      `const x = \`${value("a")}, ${value("b")}\`;`,
    ]);
  });

  it("is not a value where it names a member, a module to load or an order to the compiler", () => {
    expect(after('const x = { "key name": a }["key name"];', "text")).toEqual([
      'const x = { "key name": a }["name"];',
      'const x = { "key name": a }["key"];',
    ]);
    expect(after('const m = await import("./lazy module.ts");')).toEqual([]);
    expect(after('function f() { "use strict"; }')).toEqual([]);
    expect(after('class C { "a name" = 1; "a method"() {} get "a getter"() { return 1; } }')).toEqual([]);
  });
});

describe("what says nothing when the program runs", () => {
  it("is never tried: what a module takes and gives, types, and what is declared for the compiler alone", () => {
    const silent = [
      'import { a } from "./a module.ts";',
      'export { b } from "./b module.ts";',
      'type T = "x y" | "z w";',
      'interface I { name: "a b"; }',
      'const v = x as "cast it";',
      'function f(p: "t t"): "r r" { return p; }',
      'const typed = make<"a b">();',
    ].join("\n");
    expect(tried(silent)).toEqual([]);
  });

  it("is never a comment, whatever the comment holds", () => {
    const commented = [
      "/**",
      ' * @param {"a b"} name says "more words" than code',
      " * @returns {string} if (name > limit) fail();",
      " */",
      "// call(first, second);",
      "export type Named = { name: string };",
    ].join("\n");
    expect(tried(commented)).toEqual([]);
  });

  it("does not hide the code beside it: the value of a parameter is tried, and its type is not", () => {
    expect(after('function f(p: "t t" = "default value") { return p; }')).toEqual([
      'function f(p: "t t" = "value") { return p; }',
      'function f(p: "t t" = "default") { return p; }',
    ]);
  });
});
