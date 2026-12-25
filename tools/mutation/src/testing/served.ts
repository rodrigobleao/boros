import { makeBare, PRICE, PRICE_TEST } from "./shop.ts";

export const SERVED_TEST = "packages/shop/src/served.test.ts";

export const MARKS_OF_A_RUN = { CLAUDECODE: "1", SANDBOX_RUNTIME: "1" };

export const MARKS_OF_A_HELD_GATE = { SANDBOX_RUNTIME: "1" };

export const SERVED_CODE = `export function shown(): string {
  return "shown";
}
export function served(): string {
  return "served";
}
`;

const SHOWN_TEST = `import { expect, it } from "vitest";
import { shown } from "./price.ts";
it("shows", () => { expect(shown()).toBe("shown"); });
`;

function servedTest(starts: string): string {
  return `import { appendFileSync } from "node:fs";
import { expect, it } from "vitest";
import * as price from "./price.ts";
appendFileSync(${JSON.stringify(starts)}, "started\\n");
it("serves", () => { expect(Object.values(price).map((said) => said())).toEqual(Object.keys(price)); });
`;
}

export function makeServedShop(
  root: string,
  starts: string,
  files: Readonly<Record<string, string>> = {},
): void {
  makeBare(root, {
    "mutation.json": JSON.stringify({ notInARun: ["packages/*/src/served.test.ts"] }),
    [PRICE]: SERVED_CODE,
    [PRICE_TEST]: SHOWN_TEST,
    [SERVED_TEST]: servedTest(starts),
    ...files,
  });
}
