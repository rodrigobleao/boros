import { describe, expect, it } from "vitest";
import { EffectSchema } from "../../effects/effects.ts";
import { StreamCommandSchema } from "../../state/commands.ts";
import { StreamEventSchema } from "../../state/events.ts";
import { TEST_POLICY } from "../../testing/arbitraries.ts";
import { atItsLimits, filled } from "../../testing/limits.ts";
import {
  addressed,
  approved,
  clashed,
  effectsOfTurn,
  reviewing,
  start,
  told,
} from "../../testing/telling.ts";
import { countAndNameClashingPaths, MAX_NAMED_CLASHING_PATHS } from "../clashing-paths.ts";
import { MAX_CHANGED_PATH_CHARS } from "../risk.ts";

const pathsOf = (count: number) => Array.from({ length: count }, (_, index) => `src/file-${index}.ts`);

const HOLDERS = [
  {
    name: "the report of a clash",
    isRead: (clashing: unknown) =>
      StreamCommandSchema.safeParse({
        type: "ReportIntegration",
        ask: 1,
        outcome: { kind: "conflict", clashing },
      }).success,
  },
  {
    name: "the retry that a clash grants",
    isRead: (clashing: unknown) =>
      StreamEventSchema.safeParse({
        type: "StepRetryGranted",
        step: 0,
        attempt: 2,
        feedback: { kind: "conflict", clashing },
      }).success,
  },
];

describe.each(HOLDERS)("what $name says of the paths that clash", ({ isRead }) => {
  it("counts a whole number of files, and at least one", () => {
    expect(isRead({ count: 2, paths: [] })).toBe(true);
    expect(isRead({ count: 1, paths: [] })).toBe(true);
    expect(isRead({ count: 0, paths: [] })).toBe(false);
    expect(isRead({ count: -1, paths: [] })).toBe(false);
    expect(isRead({ count: 1.5, paths: [] })).toBe(false);
  });

  it("holds the count and the paths together, never one alone", () => {
    expect(isRead({ paths: pathsOf(1) })).toBe(false);
    expect(isRead({ count: 1 })).toBe(false);
  });

  it("counts every path it names, and may count more than it names", () => {
    expect(isRead({ count: 1, paths: pathsOf(2) })).toBe(false);
    expect(isRead({ count: 2, paths: pathsOf(2) })).toBe(true);
    expect(isRead({ count: 3, paths: pathsOf(2) })).toBe(true);
  });

  it("names as many paths as are kept of a clash, and no more", () => {
    const count = MAX_NAMED_CLASHING_PATHS + 1;
    expect(isRead({ count, paths: pathsOf(MAX_NAMED_CLASHING_PATHS - 1) })).toBe(true);
    expect(isRead({ count, paths: pathsOf(MAX_NAMED_CLASHING_PATHS) })).toBe(true);
    expect(isRead({ count, paths: pathsOf(MAX_NAMED_CLASHING_PATHS + 1) })).toBe(false);
  });

  it("names each path with a name that is not empty and no longer than a changed path", () => {
    expect(isRead({ count: 1, paths: [""] })).toBe(false);
    expect(isRead({ count: 1, paths: ["a"] })).toBe(true);
    expect(isRead({ count: 1, paths: [filled("src/", MAX_CHANGED_PATH_CHARS - 1)] })).toBe(true);
    expect(isRead({ count: 1, paths: [filled("src/", MAX_CHANGED_PATH_CHARS)] })).toBe(true);
    expect(isRead({ count: 1, paths: [filled("src/", MAX_CHANGED_PATH_CHARS + 1)] })).toBe(false);
  });
});

describe("the count and the names made of all the paths that clash", () => {
  it("are nothing when no path clashes", () => {
    expect(countAndNameClashingPaths([])).toBeUndefined();
  });

  it("keep the paths in the order they were given", () => {
    const given = ["src/orders.ts", "docs/orders.md", "README.md"];
    expect(countAndNameClashingPaths(given)).toStrictEqual({
      count: 3,
      paths: ["src/orders.ts", "docs/orders.md", "README.md"],
    });
  });

  it("name every path up to the limit, and past it only the first ones, and say how many there were", () => {
    const below = pathsOf(MAX_NAMED_CLASHING_PATHS - 1);
    const most = pathsOf(MAX_NAMED_CLASHING_PATHS);
    const above = pathsOf(MAX_NAMED_CLASHING_PATHS + 1);
    expect(countAndNameClashingPaths(below)).toStrictEqual({ count: below.length, paths: below });
    expect(countAndNameClashingPaths(most)).toStrictEqual({ count: most.length, paths: most });
    expect(countAndNameClashingPaths(above)).toStrictEqual({
      count: MAX_NAMED_CLASHING_PATHS + 1,
      paths: most,
    });
  });

  it("count a path that is too long to be named, and name the next one in its place", () => {
    const below = filled("src/a", MAX_CHANGED_PATH_CHARS - 1);
    const longest = filled("src/b", MAX_CHANGED_PATH_CHARS);
    const tooLong = filled("src/c", MAX_CHANGED_PATH_CHARS + 1);
    const others = pathsOf(MAX_NAMED_CLASHING_PATHS);
    expect(countAndNameClashingPaths([tooLong, below, longest, ...others])).toStrictEqual({
      count: MAX_NAMED_CLASHING_PATHS + 3,
      paths: [below, longest, ...others.slice(0, -2)],
    });
    expect(countAndNameClashingPaths([tooLong])).toStrictEqual({ count: 1, paths: [] });
  });
});

describe("a clash that names as many paths as it may, each as long as it may be", () => {
  const integrating = told(TEST_POLICY, reviewing(), approved).after;
  const clashing = { count: 1, paths: ["src/orders.ts"] };
  const longest = atItsLimits(
    addressed(integrating, { ...clashed, outcome: { kind: "conflict", clashing } }),
  );

  it("is really the longest that a report may say", () => {
    const paths = Array.from({ length: MAX_NAMED_CLASHING_PATHS }, () =>
      expect.stringMatching(new RegExp(`^.{${MAX_CHANGED_PATH_CHARS}}$`)),
    );
    expect(longest).toMatchObject({ outcome: { clashing: { count: MAX_NAMED_CLASHING_PATHS, paths } } });
    expect(StreamCommandSchema.parse(longest)).toStrictEqual(longest);
  });

  it("is read again as it was written, in the retry it grants and in the run that follows", () => {
    const granted = told(TEST_POLICY, integrating, longest);
    const run = told(TEST_POLICY, granted.after, start);
    const said = longest.type === "ReportIntegration" ? longest.outcome : undefined;
    expect(granted.events).toMatchObject([{ type: "StepRetryGranted", feedback: said }]);
    expect(effectsOfTurn(run)).toMatchObject([{ kind: "ExecuteRun", continues: { feedback: said } }]);
    for (const event of granted.events) expect(StreamEventSchema.parse(event)).toStrictEqual(event);
    for (const effect of effectsOfTurn(run)) expect(EffectSchema.parse(effect)).toEqual(effect);
  });

  it("stays a report that says nothing of paths when that is what it is", () => {
    const silent = addressed(integrating, clashed);
    expect(atItsLimits(silent)).toStrictEqual(silent);
  });
});
