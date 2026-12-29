import { describe, expect, it } from "vitest";
import { EffectSchema } from "../effects/effects.ts";
import { MAX_CHANGED_PATH_CHARS } from "../plan/risk.ts";
import { MAX_NAMED_OUTSIDE_PATHS, MAX_SEALED_PATH_PATTERNS } from "../plan/step-paths.ts";
import { StreamCommandSchema } from "../state/commands.ts";
import { filled } from "../testing/limits.ts";
import { commitNumber } from "../testing/walk.ts";

const pathsOf = (count: number) => Array.from({ length: count }, (_, index) => `src/file-${index}.ts`);

function isReportRead(outside: unknown): boolean {
  return StreamCommandSchema.safeParse({ type: "ReportSeal", ask: 1, commit: commitNumber(1), outside })
    .success;
}

function isSealAskedRead(expectedPaths: unknown): boolean {
  const seal = { kind: "SealStep", ask: 1, step: 0, attempt: 1, title: "Add the endpoint", expectedPaths };
  return EffectSchema.safeParse(seal).success;
}

describe("what a seal says of the paths outside its step", () => {
  it("may say that none was outside", () => {
    expect(isReportRead({ count: 0, paths: [] })).toBe(true);
  });

  it("counts a whole number of paths, never fewer than none", () => {
    expect(isReportRead({ count: -1, paths: [] })).toBe(false);
    expect(isReportRead({ count: 1.5, paths: [] })).toBe(false);
  });

  it("counts every path it names, and may count more than it names", () => {
    expect(isReportRead({ count: 2, paths: pathsOf(2) })).toBe(true);
    expect(isReportRead({ count: 1, paths: pathsOf(2) })).toBe(false);
    expect(
      isReportRead({ count: MAX_NAMED_OUTSIDE_PATHS + 5, paths: pathsOf(MAX_NAMED_OUTSIDE_PATHS) }),
    ).toBe(true);
  });

  it("names as many paths as a reviewer reads, and no more", () => {
    const count = MAX_NAMED_OUTSIDE_PATHS + 1;
    expect(isReportRead({ count, paths: pathsOf(MAX_NAMED_OUTSIDE_PATHS - 1) })).toBe(true);
    expect(isReportRead({ count, paths: pathsOf(MAX_NAMED_OUTSIDE_PATHS) })).toBe(true);
    expect(isReportRead({ count, paths: pathsOf(MAX_NAMED_OUTSIDE_PATHS + 1) })).toBe(false);
  });

  it("names each path with a name that is not empty and no longer than a changed path", () => {
    expect(isReportRead({ count: 1, paths: [filled("src/", MAX_CHANGED_PATH_CHARS - 1)] })).toBe(true);
    expect(isReportRead({ count: 1, paths: [filled("src/", MAX_CHANGED_PATH_CHARS)] })).toBe(true);
    expect(isReportRead({ count: 1, paths: [filled("src/", MAX_CHANGED_PATH_CHARS + 1)] })).toBe(false);
    expect(isReportRead({ count: 1, paths: [""] })).toBe(false);
  });
});

describe("the paths a seal is asked to compare its commit with", () => {
  it("are at least one pattern, and at most as many as all the steps of the longest plan name", () => {
    expect(isSealAskedRead([])).toBe(false);
    expect(isSealAskedRead(pathsOf(1))).toBe(true);
    expect(isSealAskedRead(pathsOf(MAX_SEALED_PATH_PATTERNS - 1))).toBe(true);
    expect(isSealAskedRead(pathsOf(MAX_SEALED_PATH_PATTERNS))).toBe(true);
    expect(isSealAskedRead(pathsOf(MAX_SEALED_PATH_PATTERNS + 1))).toBe(false);
  });

  it("are each a pattern that is not empty", () => {
    expect(isSealAskedRead([""])).toBe(false);
  });
});
