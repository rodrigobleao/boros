import { MIN_TEST_FILES_TO_PREPARE_IN_PARTS, MIN_WRONG_CHANGES_TO_PREPARE_IN_PARTS } from "../constants.ts";
import type { Sample } from "./projects.ts";
import { LOCK_THAT_NAMES_VITEST, namesCode } from "./shop.ts";

export const CODE_WITH_ONE_TEST_FILE = "packages/few/src/names.ts";

export const TEST_OF_ALMOST_ALL_WRONG_CHANGES = "packages/few/src/names.test.ts";

export const CODE_WITH_MANY_TEST_FILES = "packages/many/src/name.ts";

const NAMES_WITH_ONE_TEST_FILE = MIN_WRONG_CHANGES_TO_PREPARE_IN_PARTS - 1;

function testOfFirstNames(starts: string, count: number, code: string): string {
  return `import { appendFileSync } from "node:fs";
import { expect, it } from "vitest";
appendFileSync(${JSON.stringify(starts)}, "started for ${code}\\n");
const names = await import("./${code}");
it("holds the names", () => {
  expect(Object.values(names).sort()).toEqual(Array.from({ length: ${count} }, (_, place) => "name" + place).sort());
});
`;
}

export function changeJustLargeEnoughForParts(starts: string, wrongChangesMore = 0): Sample {
  const names = NAMES_WITH_ONE_TEST_FILE + wrongChangesMore;
  const manyTests = Array.from({ length: MIN_TEST_FILES_TO_PREPARE_IN_PARTS - 1 }, (_, place) => [
    `packages/many/src/name-${place}.test.ts`,
    testOfFirstNames(starts, 1, "name.ts"),
  ]);
  return {
    files: {
      "package.json": '{ "name": "large", "private": true, "type": "module" }\n',
      "pnpm-workspace.yaml": 'packages:\n  - "packages/*"\n',
      "pnpm-lock.yaml": LOCK_THAT_NAMES_VITEST,
      "packages/few/package.json": '{ "name": "few", "private": true, "type": "module" }\n',
      [CODE_WITH_ONE_TEST_FILE]: namesCode(names),
      [TEST_OF_ALMOST_ALL_WRONG_CHANGES]: testOfFirstNames(starts, names, "names.ts"),
      "packages/many/package.json": '{ "name": "many", "private": true, "type": "module" }\n',
      [CODE_WITH_MANY_TEST_FILES]: namesCode(1),
      ...Object.fromEntries(manyTests),
    },
    changed: [CODE_WITH_ONE_TEST_FILE, CODE_WITH_MANY_TEST_FILES],
  };
}
