import { describe, expect, it } from "vitest";
import { z } from "zod";
import { PolicySchema } from "../../policy/policy.ts";
import {
  isPatternToCome,
  listPathsToCome,
  PathPatternSchema,
  pathOfPattern,
  pathPatternSchemaOf,
} from "../path-pattern.ts";
import { MAX_CHANGED_PATH_CHARS, RiskSchema } from "../risk.ts";

const LONGEST = "a".repeat(MAX_CHANGED_PATH_CHARS);
const PAST_THE_LIMIT = `${LONGEST}a`;

const SETTINGS = [
  { setting: "a rule", riskWith: (...patterns: unknown[]) => ({ rules: [{ tier: "T3", paths: patterns }] }) },
  { setting: "the judges", riskWith: (...patterns: unknown[]) => ({ judges: { paths: patterns } }) },
  { setting: "the tests", riskWith: (...patterns: unknown[]) => ({ judges: { tests: patterns } }) },
];

const TAKEN = [
  "apps/shop/**",
  { path: "apps/shop/**", toCome: true },
  LONGEST,
  { path: LONGEST, toCome: true },
];

const REFUSED = [
  { what: "an empty text", pattern: "" },
  { what: "a text past the limit", pattern: PAST_THE_LIMIT },
  { what: "an empty path with the mark", pattern: { path: "", toCome: true } },
  { what: "a path past the limit with the mark", pattern: { path: PAST_THE_LIMIT, toCome: true } },
  { what: "a mark that is false", pattern: { path: "apps/shop/**", toCome: false } },
  { what: "a mark that is a text", pattern: { path: "apps/shop/**", toCome: "true" } },
  { what: "a path with no mark", pattern: { path: "apps/shop/**" } },
  { what: "a mark with no path", pattern: { toCome: true } },
  { what: "an unknown key", pattern: { path: "apps/shop/**", toCome: true, tocome: true } },
  { what: "a number", pattern: 3 },
];

describe("a pattern with its optional mark", () => {
  it("is held to the limit of the path of a change, which is 400 characters", () => {
    expect(MAX_CHANGED_PATH_CHARS).toBe(400);
  });

  it("answers its path and whether its files are to come", () => {
    expect(pathOfPattern("apps/shop/**")).toBe("apps/shop/**");
    expect(isPatternToCome("apps/shop/**")).toBe(false);
    const marked = PathPatternSchema.parse({ path: "apps/shop/**", toCome: true });
    expect(pathOfPattern(marked)).toBe("apps/shop/**");
    expect(isPatternToCome(marked)).toBe(true);
  });

  it("is listed by its path among those to come only when it is marked", () => {
    const patterns = ["a.lock", { path: "b.lock", toCome: true }, "c.lock", { path: "d.lock", toCome: true }];
    expect(listPathsToCome(z.array(PathPatternSchema).parse(patterns))).toEqual(["b.lock", "d.lock"]);
  });

  it("is held to the rule of the text that a setting gives it, with the mark and without", () => {
    const schema = pathPatternSchemaOf(z.string().max(3));
    for (const path of ["abc", "abcd"]) {
      expect(schema.safeParse(path).success).toBe(path === "abc");
      expect(schema.safeParse({ path, toCome: true }).success).toBe(path === "abc");
    }
  });

  it("says the two forms it may have when it has neither", () => {
    const refused = PathPatternSchema.safeParse({ path: "apps/shop/**", toCome: false });
    expect(refused.error?.issues.map(({ message }) => message)).toEqual([
      "A pattern is a text, or { path: <the text>, toCome: true } when its files are to come.",
    ]);
  });

  it("stands in a rule that names at least one", () => {
    expect(RiskSchema.safeParse({ rules: [{ tier: "T3", paths: [] }] }).success).toBe(false);
  });

  describe.each(SETTINGS)("in $setting", ({ riskWith }) => {
    it.each(TAKEN)("is kept as it was written: %j", (pattern) => {
      expect(RiskSchema.parse(riskWith(pattern))).toMatchObject(riskWith(pattern));
    });

    it("is one of at most 50 in its list", () => {
      const patterns = Array.from({ length: 51 }, (_, place) => `apps/${place}/**`);
      expect(RiskSchema.safeParse(riskWith(...patterns.slice(0, 50))).success).toBe(true);
      expect(RiskSchema.safeParse(riskWith(...patterns)).success).toBe(false);
    });

    it.each(REFUSED)("is refused when it is $what", ({ pattern }) => {
      expect(RiskSchema.safeParse(riskWith(pattern)).success).toBe(false);
      const policy = { routes: { implement: { runtime: "scripted" } }, risk: riskWith(pattern) };
      expect(PolicySchema.safeParse(policy).success).toBe(false);
    });
  });
});
