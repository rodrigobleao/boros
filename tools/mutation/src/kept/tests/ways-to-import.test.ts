import { describe, expect, it } from "vitest";
import { CHANGED, markInNewFolder, NOTICED, type TextOfEachFile } from "../../testing/project-to-mark.ts";

const MARKED = { kind: "marked", mark: expect.any(String) };

function expectMarkToHold(file: string, files: TextOfEachFile): void {
  const before = markInNewFolder({ [file]: "", ...files });
  expect(before).toEqual(MARKED);
  expect(markInNewFolder({ [file]: "\n", ...files })).not.toEqual(before);
}

describe("a file is in the mark", () => {
  it.each([
    ["an import for its effect", 'import "./deep.ts";'],
    ["an import of names", 'import { one } from "./deep.ts";'],
    ["an export from it", 'export { one } from "./deep.ts";'],
    ["an export of all of it", 'export * from "./deep.ts";'],
    ["an import while the code runs", 'export const load = () => import("./deep.ts");'],
    ["the same with the path between backticks", "export const load = () => import(`./deep.ts`);"],
    ["an import of types", 'import type { One } from "./deep.ts";'],
    ["a type that is an import", 'export type One = import("./deep.ts").One;'],
    ["an import as a value of require", 'import deep = require("./deep.ts");'],
    ["a call of require", 'const deep = require("./deep.ts");'],
    ["a call of the require of the module", 'const deep = module.require("./deep.ts");'],
    [
      "a call of a require that the file makes",
      'const require = createRequire(import.meta.url);\nrequire("./deep.ts");',
    ],
    ["the real module asked of vitest", 'const deep = await vi.importActual("./deep.ts");'],
    ["the mock of a module asked of vitest", 'const deep = await vi.importMock("./deep.ts");'],
    ["a module that vitest mocks", 'vi.mock("./deep.ts");'],
    ["a module that vitest mocks from then on", 'vi.doMock("./deep.ts", () => ({}));'],
    ["a module that vitest mocks, named by an import", 'vi.mock(import("./deep.ts"));'],
  ])("after %s", (_how, code) => {
    expectMarkToHold("packages/cart/src/deep.ts", { [CHANGED]: `${code}\n` });
  });

  it("when JavaScript of the older kind requires it", () => {
    expectMarkToHold("packages/cart/src/deep.cjs", {
      [CHANGED]: 'import "./older.cjs";\n',
      "packages/cart/src/older.cjs": 'module.exports = require("./deep.cjs");\n',
    });
  });

  it.each(["vi.mock", "vi.doMock", "vi.importMock"])("when it is a mock that %s may load", (call) => {
    const mocking = { [NOTICED.noticedBy]: `${call}("vitest");\n` };
    expectMarkToHold("__mocks__/vitest.ts", mocking);
    expectMarkToHold("packages/cart/src/__mocks__/round.ts", mocking);
  });

  it("when a file beside it imports the folder that both are in", () => {
    expectMarkToHold("packages/cart/src/index.ts", { [CHANGED]: 'import ".";\n' });
  });

  it("when code with elements in it imports it", () => {
    expectMarkToHold("packages/cart/src/deep.ts", {
      [CHANGED]: 'export const load = () => import("./shown.tsx");\n',
      "packages/cart/src/shown.tsx": 'export const shown = <div>{import("./deep.ts")}</div>;\n',
    });
  });

  it.each([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", ".json"])(
    "when the path leaves its ending %s out, or names only its folder",
    (ending) => {
      expectMarkToHold(`packages/cart/src/deep${ending}`, { [CHANGED]: 'import "./deep";\n' });
      expectMarkToHold(`packages/cart/src/deep/index${ending}`, { [CHANGED]: 'import "./deep";\n' });
    },
  );

  it("when the path is that of JavaScript that is there as it is", () => {
    expectMarkToHold("packages/cart/src/deep.js", { [CHANGED]: 'import "./deep.js";\n' });
  });

  it.each([
    ["js/deep.js", "js/deep.ts"],
    ["js/deep.jsx", "js/deep.tsx"],
    ["js/deep.mjs", "js/deep.mts"],
  ])("when the path is that of the JavaScript made from it, as %s", (path, file) => {
    expectMarkToHold(`packages/cart/src/${file}`, { [CHANGED]: `import "./${path}";\n` });
  });

  it.each([
    ["one path", "./src/deep.ts", ""],
    ["the path of the package itself", { ".": "./src/deep.ts" }, ""],
    ["conditions", { types: "./src/count.ts", default: "./src/deep.ts" }, ""],
    ["conditions, one inside another", { "./deep": { node: { import: ["./src/deep.ts"] } } }, "/deep"],
    ["a pattern", { "./*": "./src/*" }, "/deep.ts"],
    ["a pattern with an ending", { "./*.js": "./src/*.ts" }, "/deep.js"],
    ["a pattern, asked with a step to the same folder", { "./*": "./src/*" }, "/./deep.ts"],
    ["a name before a pattern", { "./*": "./src/shelf.ts", "./deep": "./src/deep.ts" }, "/deep"],
    ["the closest of two patterns", { "./*": "./src/shelf.ts", "./in/*": "./src/*" }, "/in/deep.ts"],
    ["the closest pattern first", { "./in/*": "./src/*", "./*": "./src/shelf.ts" }, "/in/deep.ts"],
  ])("when the package that is named exports it by %s", (_how, exports, asked) => {
    expectMarkToHold("packages/stock/src/deep.ts", {
      "packages/stock/package.json": JSON.stringify({ name: "@shop/stock", exports }),
      [CHANGED]: `import "@shop/stock${asked}";\n`,
      [NOTICED.noticedBy]: "",
    });
  });

  it("when a package with a name of one part exports it", () => {
    expectMarkToHold("packages/stock/src/deep.ts", {
      "packages/plain/package.json": '{ "name": "plain", "exports": { "./*": "../stock/src/*" } }',
      [CHANGED]: 'import "plain/deep.ts";\n',
    });
  });

  it.each([
    ["a path from their folder", '"tests/deep.ts"'],
    ["a path with its ending left out", '"./tests/deep"'],
    ["the start of a text with a value in it", `\`tests/deep.ts\${process.pid}\``],
    ["the middle of a text with values in it", `\`\${process.pid}/tests/deep.ts\${process.pid}\``],
    ["the end of a text with a value in it", `\`\${process.pid}/tests/deep.ts\``],
  ])("when the settings of the tests name it by %s", (_how, text) => {
    expectMarkToHold("tests/deep.ts", { "vitest.config.ts": `export default { setup: ${text} };\n` });
  });

  it("when a file in another folder that the settings at the root import names it after a value", () => {
    expectMarkToHold("tests/deep.ts", {
      "vitest.config.ts": 'export { default } from "./shared/base.ts";\n',
      "shared/base.ts": `export default { setup: \`\${process.cwd()}/tests/deep.ts\` };\n`,
    });
  });

  it("when the settings name the package of the workspace that exports it", () => {
    expectMarkToHold("packages/seeds/src/seed.ts", {
      "packages/seeds/package.json": '{ "name": "@shop/seeds", "exports": "./src/seed.ts" }',
      "vitest.config.ts": 'export default { test: { setupFiles: "@shop/seeds" } };\n',
    });
  });

  it.each([
    ["from its own folder", "./in/deep.ts", "shared/in/deep.ts"],
    ["from the folder of the settings", "./deep.ts", "packages/cart/deep.ts"],
  ])("when a file that the settings import names it, %s", (_from, text, file) => {
    expectMarkToHold(file, {
      "packages/cart/vitest.config.ts": 'export { default } from "../../shared/base.ts";\n',
      "shared/base.ts": `export default { test: { setupFiles: ${JSON.stringify(text)} } };\n`,
    });
  });
});
