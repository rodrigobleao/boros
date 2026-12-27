import type { Sample } from "./projects.ts";

export const CART_CODE_FILE = "packages/cart/src/price.ts";

export const STOCK_CODE_FILE = "packages/stock/src/count.ts";

export const CODE_OF_BOTH_PACKAGES = `export function held(): string {
  return "held";
}
export function loose(): string {
  return "loose";
}
export function served(): string {
  return "served";
}
`;

export const HOLDS_ALL = "expect([held(), loose(), served()]).toEqual(['held', 'loose', 'served']);";

const HOLDS_ONE_AND_RUNS_ANOTHER = "expect([held(), typeof loose()]).toEqual(['held', 'string']);";

const HOLDS_THE_SERVED_ONE = "expect(served()).toBe('served');";

const FAILS = "expect('the code as it is').toBe('fine');";

export function testThatSaysItStarted(
  starts: string,
  testFile: string,
  codeFile: string,
  body: string,
): string {
  return `import { appendFileSync } from "node:fs";
import { expect, it } from "vitest";
appendFileSync(${JSON.stringify(starts)}, ${JSON.stringify(`${testFile}\n`)});
const { held, loose, served } = await import("./${codeFile}");
it("says what it says", () => { ${body} });
`;
}

export function changeOfTwoPackages(starts: string): Sample {
  const testsOfPackage = (folder: string, name: string, body: string): Record<string, string> => {
    const testFile = (test: string, holds: string): Record<string, string> => {
      const path = `${folder}/src/${test}.test.ts`;
      return { [path]: testThatSaysItStarted(starts, path, `${name}.ts`, holds) };
    };
    return {
      ...testFile("broken", FAILS),
      ...testFile(name, body),
      ...testFile("served", HOLDS_THE_SERVED_ONE),
    };
  };
  return {
    files: {
      "package.json": '{ "name": "two", "private": true, "type": "module" }\n',
      "pnpm-workspace.yaml": 'packages:\n  - "packages/*"\n',
      "mutation.json": '{ "notInARun": ["packages/*/src/served.test.ts"] }\n',
      "packages/cart/package.json": '{ "name": "cart", "private": true, "type": "module" }\n',
      [CART_CODE_FILE]: CODE_OF_BOTH_PACKAGES,
      ...testsOfPackage("packages/cart", "price", HOLDS_ALL),
      "packages/stock/package.json": '{ "name": "stock", "private": true, "type": "module" }\n',
      [STOCK_CODE_FILE]: CODE_OF_BOTH_PACKAGES,
      ...testsOfPackage("packages/stock", "count", HOLDS_ONE_AND_RUNS_ANOTHER),
    },
    changed: [CART_CODE_FILE, STOCK_CODE_FILE],
  };
}
