import { describe, expect, it } from "vitest";
import { assess, filesOf, MAX_CHANGED_PATH_CHARS, MAX_NAMED_JUDGES } from "../plan/risk.ts";
import { TEST_POLICY } from "./arbitraries.ts";
import { fullPaths } from "./full-paths.ts";
import { NAMED_CHANGES } from "./telling.ts";

describe("the paths of a change, made as long and as many as they may be", () => {
  it.each(Object.entries(NAMED_CHANGES))("keep the tier that the change had: %s", (_name, change) => {
    const full = { ...change, paths: fullPaths(change.paths) };
    expect(assess(full, TEST_POLICY.risk).tier).toBe(assess(change, TEST_POLICY.risk).tier);
    expect(filesOf(full)).toBeGreaterThan(MAX_NAMED_JUDGES);
    expect(new Set(full.paths.map(({ length }) => length))).toEqual(new Set([MAX_CHANGED_PATH_CHARS]));
  });
});
