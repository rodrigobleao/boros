import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { Settings } from "../../shared/settings.ts";
import { writeIn } from "../../testing/shop.ts";
import { refuseUnfit } from "../fit.ts";

const folder = mkdtempSync(join(tmpdir(), "boros-fit-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

let projects = 0;
/** A new project that holds the given files, each of them empty. */
function project(...files: readonly string[]): string {
  const root = join(folder, `project-${++projects}`);
  for (const file of ["package.json", ...files]) writeIn(root, file, "");
  return root;
}

const SETTINGS: Settings = {
  sources: ["src/**", "lib/**"],
  tests: ["**/*.test.ts", "**/*.spec.ts"],
  notTried: ["**/testing/**"],
  notCopied: [],
  notInARun: [],
  keptVerdicts: true,
};

describe("a project that the tool can judge", () => {
  it("has code that is tried and a test, and a change of it touches no code that the tool does not read", () => {
    const root = project("src/price.ts", "test/price.spec.ts", "src/page.tsx", "src/testing/help.mjs");
    const changed = ["src/price.ts", "README.md", "scripts/build.mjs", "src/testing/help.mjs"];
    expect(refuseUnfit(root, SETTINGS, changed)).toBeUndefined();
  });
});

describe("a project that the tool cannot judge", () => {
  it("has no code that is tried: none in TypeScript, or none where the code is looked for", () => {
    const refusal = new Error(
      'No file of this project holds code to try: TypeScript, in files that end in .ts, under src/**, lib/**. A project in JavaScript is not one that this tool can judge. When the code is in other folders, name them under "sources" in mutation.json.',
    );
    const plain = project("src/price.js", "src/price.test.ts", "src/types.d.ts", "src/testing/help.ts");
    expect(() => refuseUnfit(plain, SETTINGS, [])).toThrow(refusal);
    const elsewhere = project("app/price.ts", "app/price.test.ts", "node_modules/zod/src/index.ts");
    expect(() => refuseUnfit(elsewhere, SETTINGS, [])).toThrow(refusal);
  });

  it("has no test that is named as the tests are", () => {
    const root = project("src/price.ts", "src/price.test.js", "node_modules/zod/src/zod.test.ts");
    expect(() => refuseUnfit(root, SETTINGS, [])).toThrow(
      new Error(
        'No test file was found in this project: one is named **/*.test.ts, **/*.spec.ts, and vitest runs it. When the tests are named another way, say how under "tests" in mutation.json. Tests of another runner are not ones that this tool can run.',
      ),
    );
  });
});

describe("a change that the tool cannot judge", () => {
  it("touches code of the project that the tool does not read, of whichever kind", () => {
    const root = project("src/price.ts", "src/price.test.ts");
    const changed = [
      "src/price.ts",
      "src/page.tsx",
      "lib/old.js",
      "lib/older.cjs",
      "src/new.mts",
      "docs/site.js",
    ];
    expect(() => refuseUnfit(root, SETTINGS, changed)).toThrow(
      new Error(
        "The change touches code that this tool does not read: src/page.tsx, lib/old.js, lib/older.cjs, src/new.mts. It reads TypeScript in files that end in .ts, and nobody would try a wrong change to these. First move that code into files that end in .ts, so that its lines are tried. Whether code of the project is judged at all is for its owner to say, and not for a change to.",
      ),
    );
  });
});
