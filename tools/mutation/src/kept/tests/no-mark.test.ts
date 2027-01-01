import { chmodSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  CHANGED,
  markInNewFolder,
  NOTICED,
  NOTICING_TEST,
  PROJECT_TO_MARK,
  type TextOfEachFile,
  writeProjectInFolder,
} from "../../testing/project-to-mark.ts";
import { markVerdicts } from "../mark-of-verdict.ts";

const MARKED = { kind: "marked", mark: expect.any(String) };

const leadsNowhere = (file: string, module: string): string =>
  `${file} imports "${module}", which leads to no file of the project and to no package that its lock names.`;

describe("a verdict has no mark, and the caller is told why", () => {
  it("when the project has no lock at its root", () => {
    const lockBelow = { "packages/cart/pnpm-lock.yaml": "vitest@5.1.2:\n" };
    expect(markInNewFolder(lockBelow, NOTICED, ["pnpm-lock.yaml"])).toEqual({
      kind: "unmarked",
      doubts: [
        "The project has neither pnpm-lock.yaml nor package-lock.json at its root, so which packages its tests run with is not known.",
      ],
    });
  });

  it.each([
    ["a name", "export const load = (name: string) => import(name);"],
    ["a text with a value in it", `export const load = (name: string) => import(\`./\${name}.ts\`);`],
    ["a name given to require", "export const load = (name: string) => require(name);"],
    ["what another call answers", "export const load = () => import(nameOf());"],
  ])("when an import has %s for a path", (_what, code) => {
    expect(markInNewFolder({ "packages/cart/src/digits.ts": code })).toEqual({
      kind: "unmarked",
      doubts: ["packages/cart/src/digits.ts imports a path that is not a plain text."],
    });
  });

  it.each(['import.meta.glob("./*.ts");', 'import.meta.glob(["./*.ts", "!./price.ts"], { eager: true });'])(
    "when a file imports by a pattern, as in %s",
    (code) => {
      expect(markInNewFolder({ [CHANGED]: code })).toEqual({
        kind: "unmarked",
        doubts: [`${CHANGED} imports every file that a pattern names, which this tool does not follow.`],
      });
    },
  );

  it.each([
    "const load = createRequire(import.meta.url);",
    'createRequire(import.meta.url)("./round.ts");',
    "const loaded = createRequire(import.meta.url).cache;",
    "const load = nodeModule.createRequire(import.meta.url);",
  ])("when a file makes a require that is not followed, as in %s", (code) => {
    expect(markInNewFolder({ [CHANGED]: code })).toEqual({
      kind: "unmarked",
      doubts: [`${CHANGED} makes a require of its own, and what it loads is not followed.`],
    });
  });

  it.each(["require('./gone.ts');", "vi.importActual('./gone.ts');", "vi.mock('./gone.ts', () => ({}));"])(
    "when a call leads to no file, as in %s",
    (code) => {
      expect(markInNewFolder({ [CHANGED]: code })).toEqual({
        kind: "unmarked",
        doubts: [leadsNowhere(CHANGED, "./gone.ts")],
      });
    },
  );

  it.each([
    ["the changed file", CHANGED],
    ["the test", NOTICING_TEST],
    ["a file two steps away", "packages/cart/src/tools.ts"],
    ["the settings of the tests", "vitest.config.ts"],
    ["the set-up file", "vitest.seed.ts"],
  ])("when a relative import of %s leads to no file", (_what, file) => {
    expect(markInNewFolder({ [file]: 'import "./gone.ts";\n' })).toEqual({
      kind: "unmarked",
      doubts: [leadsNowhere(file, "./gone.ts")],
    });
  });

  it.each([
    ["exports nothing", undefined, "@shop/stock"],
    ["does not export the name", { "./other": "./src/count.ts" }, "@shop/stock/other/count.ts"],
    ["does not export the start of a pattern", { "./in/*": "./src/*" }, "@shop/stock/count.ts"],
    ["does not export the end of a pattern", { "./*.js": "./src/count.ts" }, "@shop/stock/count.ts"],
    ["keeps the name to itself", { "./*": "./src/*", "./count.ts": null }, "@shop/stock/count.ts"],
    [
      "exports a file that is not there for one of its conditions",
      { ".": { types: "./made/count.d.ts", default: "./src/count.ts" } },
      "@shop/stock",
    ],
  ])("when a package of the workspace %s", (_what, exports, module) => {
    const files = {
      "packages/stock/package.json": JSON.stringify({ name: "@shop/stock", exports }),
      [NOTICING_TEST]: `import "${module}";\n`,
    };
    expect(markInNewFolder(files)).toEqual({
      kind: "unmarked",
      doubts: [leadsNowhere(NOTICING_TEST, module)],
    });
  });

  it.each(["@/round.ts", "#round", "unknown", "@shop/unknown", ".hidden"])(
    "when nothing says what the name %s is",
    (module) => {
      expect(markInNewFolder({ [CHANGED]: `import "${module}";\n` })).toEqual({
        kind: "unmarked",
        doubts: [leadsNowhere(CHANGED, module)],
      });
    },
  );

  it("when one of two packages of the same name does not export what is imported", () => {
    const files = { "packages/second/package.json": '{ "name": "@shop/stock" }' };
    expect(markInNewFolder(files)).toEqual({
      kind: "unmarked",
      doubts: [leadsNowhere(NOTICING_TEST, "@shop/stock/count.ts")],
    });
  });

  it.each(["shown.vue", "shown.ts.txt", "shown.json.txt"])(
    "when %s is imported, which may import others in a way that is not read",
    (name) => {
      const files = { [CHANGED]: `import "./${name}";\n`, [`packages/cart/src/${name}`]: "" };
      expect(markInNewFolder(files)).toEqual({
        kind: "unmarked",
        doubts: [`${CHANGED} imports "./${name}", and this tool does not read what such a file imports.`],
      });
    },
  );

  it("when one of the files that an import may lead to is of a kind that is not read", () => {
    const exports = { ".": { types: "./src/count.ts", default: "./src/shown.vue" } };
    const files = {
      "packages/stock/package.json": JSON.stringify({ name: "@shop/stock", exports }),
      "packages/stock/src/shown.vue": "",
      [NOTICING_TEST]: 'import "@shop/stock";\n',
    };
    expect(markInNewFolder(files)).toEqual({
      kind: "unmarked",
      doubts: [
        `${NOTICING_TEST} imports "@shop/stock", and this tool does not read what such a file imports.`,
      ],
    });
  });
});

describe("a verdict has a mark", () => {
  it.each([
    [
      "pnpm-lock.yaml",
      "importers:\n\n  .:\n    dependencies:\n      zod:\n        specifier: 4.6.7\n",
      "zod",
    ],
    ["pnpm-lock.yaml", "packages:\n\n  '@types/node@24.19.5':\n    engines: {}\n", "@types/node/fs.js"],
    ["package-lock.json", '{ "packages": { "node_modules/zod": {} } }\n', "zod/mini"],
    ["package-lock.json", '{ "packages": { "node_modules/@types/node": {} } }\n', "@types/node"],
  ])("when %s names the installed package, as in %s", (lock, text, module) => {
    const files = { [lock]: text, [CHANGED]: `import "${module}";\n`, [NOTICING_TEST]: "" };
    const settings = ["vitest.config.ts", ...(lock === "pnpm-lock.yaml" ? [] : ["pnpm-lock.yaml"])];
    expect(markInNewFolder(files, NOTICED, settings)).toEqual(MARKED);
  });

  it.each(["node:fs", "fs", "node:test"])("when what is imported comes with Node, as %s", (module) => {
    expect(markInNewFolder({ [CHANGED]: `import "${module}";\n` })).toEqual(MARKED);
  });

  it.each<[string, TextOfEachFile]>([
    ["a call that is no import is given a value", { [CHANGED]: 'Math.round(price);\nsay("./gone.ts");\n' }],
    ["a call that loads a module is given none", { [CHANGED]: "require();\n" }],
    ["a path is only resolved", { [CHANGED]: 'import.meta.resolve("./gone.ts");\n' }],
    ["a file looks for files by a pattern", { [CHANGED]: 'fs.glob("./*.ts");\n' }],
    [
      "a file makes a require only to resolve a path",
      { [CHANGED]: 'createRequire(import.meta.url).resolve("./gone.ts");\n' },
    ],
    ["a file exports only what it holds", { [CHANGED]: "const one = 1;\nexport { one };\n" }],
    ["a file of JSON holds the name of a package", { "packages/cart/names.json": '{ "name": "vitest" }' }],
    ["a package file is no JSON", { "packages/broken/package.json": "{" }],
    ["a package file has no name", { "packages/nameless/package.json": '{ "type": "module" }' }],
    [
      "the settings name a text that shows code",
      { "vitest.config.ts": 'export default { readme: "notes.md" };\n', "notes.md": 'import "./gone.ts";\n' },
    ],
  ])("when %s", (_what, files) => {
    expect(markInNewFolder(files)).toEqual(MARKED);
  });
});

it("a package file that cannot be read is a failure, and not a package without a name", () => {
  const root = mkdtempSync(join(tmpdir(), "boros-no-mark-"));
  try {
    writeProjectInFolder(root, PROJECT_TO_MARK);
    chmodSync(join(root, "packages/stock/package.json"), 0);
    expect(() => markVerdicts(root, { notCopied: [] }, [NOTICED])).toThrow(/EACCES/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
