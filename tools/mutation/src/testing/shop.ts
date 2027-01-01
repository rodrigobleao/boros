import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** The folder of this repository, whose own settings some tests read. */
export const HERE = fileURLToPath(new URL("../../../../", import.meta.url));

/** The packages that are installed for this repository, which the small one borrows to run its tests. */
const INSTALLED = join(HERE, "node_modules");

/** The file of the small repository whose lines are tried. */
export const PRICE = "packages/shop/src/price.ts";

export const PRICE_CODE = `export function shipsFree(total: number): boolean {
  if (total > 100) return true;
  return false;
}

export function label(amount: number): string {
  return \`Total due: \${amount}\`;
}

export function greeting(name: string): string {
  return \`Welcome back, \${name}\`;
}

export function unused(): string {
  return "never called";
}
`;

const FILES: Readonly<Record<string, string>> = {
  "package.json": '{ "name": "small", "private": true, "type": "module", "workspaces": ["packages/*"] }\n',
  "vitest.config.ts": `import { defineConfig } from "vitest/config";
export default defineConfig({ test: { include: ["packages/**/src/**/*.test.ts"] } });
`,
  "packages/shop/package.json": '{ "name": "shop", "private": true, "type": "module" }\n',
  [PRICE]: PRICE_CODE,
  // The test beside the code, named after it: it is asked first.
  "packages/shop/src/price.test.ts": `import { expect, it } from "vitest";
import { greeting, shipsFree } from "./price.ts";
it("ships a large order for free, and not a small one", () => {
  expect(shipsFree(150)).toBe(true);
  expect(shipsFree(50)).toBe(false);
});
it("greets by name", () => {
  expect(greeting("Ana")).toContain("back");
});
`,
  // Another test of the package: it holds the limit, which the first one does not.
  "packages/shop/src/edge.test.ts": `import { expect, it } from "vitest";
import { shipsFree } from "./price.ts";
it("does not ship an order of exactly the limit for free", () => {
  expect(shipsFree(100)).toBe(false);
});
`,
  // A program of its own, and the test that starts it: the label only ever runs there.
  "packages/shop/src/program.ts": `import { label } from "./price.ts";
console.log(label(Number(process.argv[2])));
`,
  "packages/shop/src/program.test.ts": `import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
it("prints what is due", () => {
  const program = fileURLToPath(new URL("./program.ts", import.meta.url));
  const printed = execFileSync(process.execPath, [program, "3"], { encoding: "utf8" });
  expect(printed).toBe("Total due: 3\\n");
});
`,
  // A test of another package that would notice what the tests of the shop do not. It does not count.
  "packages/other/package.json": '{ "name": "other", "private": true, "type": "module" }\n',
  "packages/other/src/far.test.ts": `import { expect, it } from "vitest";
import { greeting, unused } from "../../shop/src/price.ts";
it("holds every word, from far away", () => {
  expect(greeting("Ana")).toBe("Welcome back, Ana");
  expect(unused()).toBe("never called");
});
`,
};

/** A patch that adds every line of a file, as git writes one for a new file. */
export function addingAll(file: string, text: string): string {
  const lines = text.endsWith("\n") ? text.slice(0, -1).split("\n") : text.split("\n");
  const added = lines.map((line) => `+${line}`).join("\n");
  return `diff --git a/${file} b/${file}\nnew file mode 100644\n--- /dev/null\n+++ b/${file}\n@@ -0,0 +1,${lines.length} @@\n${added}\n`;
}

/** Writes a file of a small repository, with the folders above it. */
export function writeIn(root: string, file: string, text: string): void {
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(join(root, file), text);
}

/**
 * Makes a small repository of two packages in a folder, with tests that a real runner runs. Its
 * tests hold some of its code and not all of it, each in a way that the round has to tell apart.
 */
export function makeShop(root: string): void {
  for (const [file, text] of Object.entries(FILES)) writeIn(root, file, text);
  symlinkSync(INSTALLED, join(root, "node_modules"));
}

/** The test file beside the price file, named after it. */
export const PRICE_TEST = "packages/shop/src/price.test.ts";

export const LOCK_THAT_NAMES_VITEST =
  "packages:\n\n  vitest@5.1.2:\n    resolution: {integrity: sha512-one}\n";

const BARE = ["package.json", "vitest.config.ts", "packages/shop/package.json"];

/**
 * Makes the smallest repository that a real runner runs: one package, with the files that a test
 * gives it and no other. A round on it takes a second or two.
 */
export function makeBare(root: string, files: Readonly<Record<string, string>>): void {
  for (const file of BARE) writeIn(root, file, FILES[file] ?? "");
  for (const [file, text] of Object.entries(files)) writeIn(root, file, text);
  symlinkSync(INSTALLED, join(root, "node_modules"));
}

/** A file of so many names, one on each line: each line offers one wrong change, the name emptied. */
export function namesCode(count: number): string {
  return Array.from({ length: count }, (_, index) => `export const NAME${index} = "name${index}";\n`).join(
    "",
  );
}

/** The test that holds the first so many of those names, each word for word. */
export function namesTest(count: number): string {
  const held = Array.from(
    { length: count },
    (_, index) => `  expect(names.NAME${index}).toBe("name${index}");`,
  );
  return `import { expect, it } from "vitest";
import * as names from "./price.ts";
it("holds the names", () => {
${held.join("\n")}
});
`;
}
