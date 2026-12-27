import type { Sample } from "./projects.ts";
import { CODE_OF_BOTH_PACKAGES, testThatSaysItStarted } from "./two-packages.ts";

export const CODE_FILE_OF_MANY_TESTS = "src/words.ts";

export const FAILING_ONE_OF_MANY_TESTS = "src/c-fails.test.ts";

export const PASSING_ONES_OF_MANY_TESTS = [
  "src/a-holds-one.test.ts",
  "src/b-only-runs.test.ts",
  "src/d-only-loads.test.ts",
  "src/e-holds-two.test.ts",
] as const;

const BODY_OF_EACH_TEST: Readonly<Record<string, string>> = {
  "src/a-holds-one.test.ts": "expect(held()).toBe('held');",
  "src/b-only-runs.test.ts": "expect(typeof loose()).toBe('string');",
  "src/d-only-loads.test.ts": "expect(served).toBeTypeOf('function');",
  "src/e-holds-two.test.ts": "expect([held(), typeof loose()]).toEqual(['held', 'string']);",
  [FAILING_ONE_OF_MANY_TESTS]: "expect('the code as it is').toBe('fine');",
};

export function changeHeldByManyTests(starts: string): Sample {
  const tests = Object.entries(BODY_OF_EACH_TEST).map(([file, body]) => [
    file,
    testThatSaysItStarted(starts, file, "words.ts", body),
  ]);
  return {
    files: {
      "package.json": '{ "name": "one", "private": true, "type": "module" }\n',
      [CODE_FILE_OF_MANY_TESTS]: CODE_OF_BOTH_PACKAGES,
      ...Object.fromEntries(tests),
    },
    changed: [CODE_FILE_OF_MANY_TESTS],
  };
}
