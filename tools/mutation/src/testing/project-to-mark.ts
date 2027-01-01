import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type MarkOfVerdict, markVerdicts, type NoticedWrongChange } from "../kept/mark-of-verdict.ts";
import { writeIn } from "./shop.ts";

export type TextOfEachFile = Readonly<Record<string, string>>;

export const CHANGED = "packages/cart/src/price.ts";

export const NOTICING_TEST = "packages/cart/src/tests/price.test.ts";

export const NOTICED: NoticedWrongChange = {
  mutant: { file: CHANGED, start: 40, end: 41, kind: "comparison", replacement: ">=" },
  noticedBy: NOTICING_TEST,
};

export const PROJECT_TO_MARK: TextOfEachFile = {
  "package.json": '{ "name": "shop", "private": true }\n',
  "pnpm-lock.yaml": "packages:\n\n  vitest@5.1.2:\n    resolution: {integrity: sha512-one}\n",
  "vitest.config.ts": `import { defineConfig } from "vitest/config";
import { LIMIT } from "./vitest.limits.ts";
export default defineConfig({ test: { setupFiles: ["./vitest.seed.ts"], testTimeout: LIMIT } });
`,
  "vitest.limits.ts": "export const LIMIT = 1;\n",
  "vitest.seed.ts": 'import "./seeds/one.ts";\n',
  "seeds/one.ts": "export const SEED = 1;\n",
  "packages/cart/package.json": '{ "name": "@shop/cart", "private": true }\n',
  [CHANGED]: 'import { round } from "./round.ts";\nexport const price = round(2);\n',
  "packages/cart/src/round.ts": 'export { round } from "./digits.ts";\n',
  "packages/cart/src/digits.ts": "export const round = Math.round;\n",
  "packages/cart/src/apart.ts": "export const APART = 1;\n",
  [NOTICING_TEST]: `import { expect, it } from "vitest";
import { STOCK } from "@shop/stock/count.ts";
import { price } from "../price.ts";
import { bench } from "../bench.ts";
it("has a price", () => expect(bench(price)).toBe(STOCK));
`,
  "packages/cart/src/bench.ts": 'export { bench } from "./tools.ts";\n',
  "packages/cart/src/tools.ts": "export const bench = (one: number) => one;\n",
  "packages/stock/package.json": '{ "name": "@shop/stock", "exports": { "./*": "./src/*" } }\n',
  "packages/stock/src/count.ts": 'export { STOCK } from "./shelf.ts";\n',
  "packages/stock/src/shelf.ts": "export const STOCK = 2;\n",
};

export function writeProjectInFolder(root: string, files: TextOfEachFile): void {
  for (const [file, text] of Object.entries(files)) writeIn(root, file, text);
}

export function markInNewFolder(
  edits: TextOfEachFile = {},
  noticed: NoticedWrongChange = NOTICED,
  leftOut: readonly string[] = [],
): MarkOfVerdict | undefined {
  const root = mkdtempSync(join(tmpdir(), "boros-mark-"));
  try {
    const files = Object.entries({ ...PROJECT_TO_MARK, ...edits }).filter(
      ([file]) => !leftOut.includes(file),
    );
    writeProjectInFolder(root, Object.fromEntries(files));
    return markVerdicts(root, { notCopied: [] }, [noticed])[0];
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
