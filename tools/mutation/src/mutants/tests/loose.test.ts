import { afterAll, describe, expect, it } from "vitest";
import { trying } from "../../testing/tried.ts";

const { tried, after, close } = trying();
afterAll(close);

describe("a schema", () => {
  it("loses each of its constraints, one at a time, in a chain that starts at zod", () => {
    expect(after("const Id = z.string().min(1).max(40);", "schema")).toEqual([
      "const Id = z.string().max(40);",
      "const Id = z.string().min(1);",
    ]);
    expect(after("const Count = z.number().int().nonnegative();", "schema")).toEqual([
      "const Count = z.number().nonnegative();",
      "const Count = z.number().int();",
    ]);
  });

  it("loses every kind of constraint that zod has", () => {
    const constraints = [
      "min(1)",
      "max(1)",
      "length(1)",
      "nonempty()",
      "int()",
      "positive()",
      "nonnegative()",
      "negative()",
      "nonpositive()",
      "gt(1)",
      "gte(1)",
      "lt(1)",
      "lte(1)",
      "multipleOf(2)",
      "finite()",
      "regex(pattern)",
      "startsWith(start)",
      "endsWith(end)",
      "includes(part)",
      "email()",
      "url()",
      "uuid()",
      "strict()",
      "refine(holds)",
      "superRefine(holds)",
    ];
    for (const constraint of constraints) {
      expect(after(`const S = z.thing().${constraint};`, "schema")).toEqual(["const S = z.thing();"]);
    }
  });

  it("is made loose where it is strict: a field that it does not name gets through", () => {
    expect(after("const S = z.strictObject({ a: z.string() });", "schema")).toEqual([
      "const S = z.object({ a: z.string() });",
    ]);
  });

  it("is said in words, on the line of the constraint", () => {
    const code = "const Id = z\n  .string()\n  .min(1)\n  .regex(ID);\nconst S = z.strictObject({});";
    expect(tried(code).map((mutant) => `${mutant.line} ${mutant.kind} ${mutant.shown}`)).toEqual([
      "3 schema `.min(1)` left out of the schema",
      "4 schema `.regex(ID)` left out of the schema",
      "5 schema `z.strictObject` as `z.object`",
    ]);
  });

  it("is only one of zod: the same names elsewhere are left alone", () => {
    expect(after("const low = Math.min(a, b);", "schema")).toEqual([]);
    expect(after("const S = this.z.string().min(1);", "schema")).toEqual([]);
    expect(after("const S = zod.string().min(1);", "schema")).toEqual([]);
    expect(after("const S = z.string().optional();", "schema")).toEqual([]);
    expect(after("const S = z.object({});", "schema")).toEqual([]);
    expect(after("const S = items[0].min(1);", "schema")).toEqual([]);
  });
});

describe("a pattern", () => {
  it("is tried on its own line", () => {
    expect(tried("const a = b;\nconst P = /^a/;", [2]).map(({ line, kind }) => `${line} ${kind}`)).toEqual([
      "2 pattern",
    ]);
  });

  it("loses the anchor at its start and the one at its end, each alone, in the order of the code", () => {
    expect(after("const ID = /^[a-z]+$/u;", "pattern")).toEqual([
      "const ID = /[a-z]+$/u;",
      "const ID = /^[^a-z]+$/u;",
      "const ID = /^[a-z]+/u;",
    ]);
  });

  it("keeps a dollar that is a mark and not an anchor", () => {
    expect(after("const PRICE = /a\\$/;", "pattern")).toEqual([]);
    expect(after("const PRICE = /a\\\\$/;", "pattern")).toEqual(["const PRICE = /a\\\\/;"]);
    expect(after("const EITHER = /a$|b/;", "pattern")).toEqual([]);
    expect(after("const HAT = /a^/;", "pattern")).toEqual([]);
  });

  it("turns each class around, between brackets and of one mark", () => {
    expect(after("const P = /[ab][^c]/;", "pattern")).toEqual([
      "const P = /[^ab][^c]/;",
      "const P = /[ab][c]/;",
    ]);
    expect(after("const P = /\\d\\D\\w\\W\\s\\S\\n/;", "pattern")).toEqual([
      "const P = /\\D\\D\\w\\W\\s\\S\\n/;",
      "const P = /\\d\\d\\w\\W\\s\\S\\n/;",
      "const P = /\\d\\D\\W\\W\\s\\S\\n/;",
      "const P = /\\d\\D\\w\\w\\s\\S\\n/;",
      "const P = /\\d\\D\\w\\W\\S\\S\\n/;",
      "const P = /\\d\\D\\w\\W\\s\\s\\n/;",
    ]);
  });

  it("takes a bracket inside a class, and an escaped one, for a mark", () => {
    expect(after("const P = /[[]x[\\]]\\[/;", "pattern")).toEqual([
      "const P = /[^[]x[\\]]\\[/;",
      "const P = /[[]x[^\\]]\\[/;",
    ]);
    expect(after("const P = /[\\d]/;", "pattern")).toEqual(["const P = /[^\\d]/;", "const P = /[\\D]/;"]);
  });

  it("is said in words", () => {
    expect(tried("const P = /^[a]\\d$/;").map((mutant) => mutant.shown)).toEqual([
      "the pattern `/^[a]\\d$/` without its `^`",
      "the pattern `/^[a]\\d$/` with `[^` for `[`",
      "the pattern `/^[a]\\d$/` with `\\D` for `\\d`",
      "the pattern `/^[a]\\d$/` without its `$`",
    ]);
    expect(tried("const P = /[^a]/;").map((mutant) => mutant.shown)).toEqual([
      "the pattern `/[^a]/` with `[` for `[^`",
    ]);
  });
});
