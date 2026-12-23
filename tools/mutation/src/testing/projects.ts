import { mkdirSync, realpathSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { addingAll, HERE, namesCode, writeIn } from "./shop.ts";

/**
 * Where the test runner of this repository really is. A project made here gets a link to it in a
 * folder of installed packages of its own, as a package manager leaves one, and nothing else of
 * what is installed for this repository: the tool may need nothing of it there.
 */
const VITEST = realpathSync(join(HERE, "node_modules", "vitest"));

/** Installs the test runner in a folder of a project. */
export function installVitest(root: string, folder = ""): void {
  const installed = join(root, folder, "node_modules");
  mkdirSync(installed, { recursive: true });
  symlinkSync(VITEST, join(installed, "vitest"));
}

/** A project that is tried: its files, where its runner is installed, and the files of its change. */
export type Sample = {
  readonly files: Readonly<Record<string, string>>;
  /** The folders that the runner is installed in. The root, when none is named. */
  readonly vitestIn?: readonly string[];
  /** The files that the change adds, every line of them. */
  readonly changed: readonly string[];
};

/** Makes the project of a sample in a folder that is not there yet. */
export function makeProject(root: string, { files, vitestIn = [""] }: Sample): void {
  for (const [file, text] of Object.entries(files)) writeIn(root, file, text);
  for (const folder of vitestIn) installVitest(root, folder);
}

/** The change of a sample, as a patch. */
export function patchOf({ files, changed }: Sample): string {
  return changed.map((file) => addingAll(file, files[file] ?? "")).join("");
}

/** What a test says to hold the first so many names of a file of names, each word for word. */
function held(count: number): string {
  return Array.from(
    { length: count },
    (_, index) => `  expect(names.NAME${index}).toBe("name${index}");`,
  ).join("\n");
}

/** A test file that holds the first so many names of the file it imports. */
function holding(count: number, from: string): string {
  return `import { expect, it } from "vitest";
import * as names from "${from}";
it("holds the names", () => {
${held(count)}
});
`;
}

/** One package, with nothing that tells the runner how to run: code under `src`, the test beside it. */
export function onePackage(heldNames: number): Sample {
  return {
    files: {
      "package.json": '{ "name": "one", "private": true, "type": "module" }\n',
      "src/price.ts": namesCode(2),
      "src/price.test.ts": holding(heldNames, "./price.ts"),
    },
    changed: ["src/price.ts"],
  };
}

/** One package whose tests are in a folder of their own, apart from the code. */
export function testsApart(heldNames: number): Sample {
  return {
    files: {
      "package.json": '{ "name": "apart", "private": true, "type": "module" }\n',
      "src/price.ts": namesCode(2),
      "test/price.test.ts": holding(heldNames, "../src/price.ts"),
    },
    changed: ["src/price.ts"],
  };
}

/** A test file of the cart that holds the first so many of its names, with what its package gives it and imports nothing for. */
function cartTest(heldNames: number): string {
  return `import * as names from "./price.ts";
it("holds the names", () => {
${held(heldNames)}
});
`;
}

/**
 * A workspace of pnpm with two packages, each with a runner of its own and none at the root. The
 * cart says how its tests run, in a file of its own: `it` and `expect` are there without being
 * imported, so its tests only run when the runner is started in its folder. The test beside its
 * code holds the first name, and another one holds so many. The stock holds every name of the cart
 * from far away, which does not count.
 */
export function workspace(heldNames: number): Sample {
  return {
    files: {
      "package.json": '{ "name": "two", "private": true }\n',
      "pnpm-workspace.yaml": 'packages:\n  - "packages/*"\n',
      "packages/cart/package.json": '{ "name": "cart", "private": true, "type": "module" }\n',
      "packages/cart/vitest.config.ts": `import { defineConfig } from "vitest/config";
export default defineConfig({ test: { globals: true } });
`,
      "packages/cart/src/price.ts": namesCode(2),
      "packages/cart/src/price.test.ts": cartTest(1),
      "packages/cart/src/more.test.ts": cartTest(heldNames),
      "packages/stock/package.json": '{ "name": "stock", "private": true, "type": "module" }\n',
      "packages/stock/src/far.test.ts": holding(2, "../../cart/src/price.ts"),
    },
    vitestIn: ["packages/cart", "packages/stock"],
    changed: ["packages/cart/src/price.ts"],
  };
}

/**
 * The same workspace with one test in the cart, which holds both names, and a runner that breaks
 * the second time it is started there: it writes a line in `starts` each time, outside every copy.
 */
export function breakingOnce(starts: string): Sample {
  const { files, ...rest } = workspace(2);
  const { "packages/cart/src/more.test.ts": _, ...kept } = files;
  return {
    ...rest,
    files: {
      ...kept,
      "packages/cart/src/price.test.ts": cartTest(2),
      "packages/cart/vitest.config.ts": `import { appendFileSync, readFileSync } from "node:fs";
import { defineConfig } from "vitest/config";
const starts = ${JSON.stringify(starts)};
appendFileSync(starts, "started\\n");
if (readFileSync(starts, "utf8") === "started\\nstarted\\n") throw new Error("the runner breaks this once");
export default defineConfig({ test: { globals: true } });
`,
    },
  };
}

/**
 * A project that is laid out as no other, and says so: code under `lib`, tests under `spec` and
 * named as specs, made code that no test holds, and data that no copy should take. Its test fails
 * where the data is, so it passes only in a copy that left the data behind.
 */
export function told(heldNames: number, settings: string): Sample {
  return {
    files: {
      "package.json": '{ "name": "told", "private": true, "type": "module" }\n',
      "mutation.json": settings,
      "vitest.config.ts": `import { defineConfig } from "vitest/config";
export default defineConfig({ test: { include: ["spec/**/*.spec.ts"] } });
`,
      "lib/price.ts": namesCode(2),
      "lib/made/words.ts": 'export const MADE = "by a program";\n',
      "spec/price.spec.ts": `import { existsSync } from "node:fs";
${holding(heldNames, "../lib/price.ts")}it("runs where the data is not", () => {
  expect(existsSync(new URL("../data", import.meta.url))).toBe(false);
});
`,
      "data/large.bin": "as large as data is\n",
    },
    changed: ["lib/price.ts", "lib/made/words.ts"],
  };
}

/** What that project tells of itself. */
export const TOLD = `{
  "sources": ["lib/**"],
  "tests": ["spec/**/*.spec.ts"],
  "notTried": ["lib/made/**"],
  "notCopied": ["data"]
}
`;
