import { describe, expect, it } from "vitest";
import { withTypeScriptParser } from "../../typescript-parser.ts";
import { importsOfSourceFile } from "../imports.ts";

const importsOfText = (text: string) =>
  withTypeScriptParser((parseSourceFile) =>
    importsOfSourceFile(parseSourceFile("packages/kernel/src/a.ts", text)),
  );

describe("the imports of a file of code", () => {
  it("are read from each kind of import and export, with the line of the name of the module", () => {
    const text = [
      'import { z } from "zod";',
      'import type { Finding } from "./finding.ts";',
      'import "./side-effect.ts";',
      'export { one } from "./one.ts";',
      'export * from "./all.ts";',
      "export async function later() {",
      '  return await import("node:fs");',
      "}",
    ].join("\n");

    expect(importsOfText(text)).toEqual([
      { path: "packages/kernel/src/a.ts", line: 1, specifier: "zod" },
      { path: "packages/kernel/src/a.ts", line: 2, specifier: "./finding.ts" },
      { path: "packages/kernel/src/a.ts", line: 3, specifier: "./side-effect.ts" },
      { path: "packages/kernel/src/a.ts", line: 4, specifier: "./one.ts" },
      { path: "packages/kernel/src/a.ts", line: 5, specifier: "./all.ts" },
      { path: "packages/kernel/src/a.ts", line: 7, specifier: "node:fs" },
    ]);
  });

  it("are read where a type is taken from a module by its name, with no declaration of an import", () => {
    const text = [
      'export type Wake = import("./run.ts").Wake;',
      'export type Run = typeof import("./run-module.ts");',
      'export type Wakes = Map<string, import("./list.ts").List<import("./inner.ts").Inner>>;',
      'import type Stop = require("./stop.ts");',
    ].join("\n");

    expect(importsOfText(text)).toEqual([
      { path: "packages/kernel/src/a.ts", line: 1, specifier: "./run.ts" },
      { path: "packages/kernel/src/a.ts", line: 2, specifier: "./run-module.ts" },
      { path: "packages/kernel/src/a.ts", line: 3, specifier: "./list.ts" },
      { path: "packages/kernel/src/a.ts", line: 3, specifier: "./inner.ts" },
      { path: "packages/kernel/src/a.ts", line: 4, specifier: "./stop.ts" },
    ]);
  });

  it("are read from a name written between backticks, when nothing is put into it", () => {
    const text = `export const one = import(\`./one.ts\`);\nexport const other = import(\`./\${name}.ts\`);\n`;

    expect(importsOfText(text)).toEqual([
      { path: "packages/kernel/src/a.ts", line: 1, specifier: "./one.ts" },
    ]);
  });

  it("are none for an export of local names, a call that is not import, or a name that is not written out", () => {
    const text = [
      "const one = 1;",
      "export { one };",
      'require("yaml");',
      "const name = `zod`;",
      "export const loaded = import(name);",
    ].join("\n");

    expect(importsOfText(text)).toEqual([]);
  });

  it("are read inside the name of a module that is not written out", () => {
    const text = 'export const loaded = import((await import("./names.ts")).first);\n';

    expect(importsOfText(text)).toEqual([
      { path: "packages/kernel/src/a.ts", line: 1, specifier: "./names.ts" },
    ]);
  });

  it("are read after the comments that come before them", () => {
    expect(importsOfText('// a first line\n\n/* more */ import { z } from "zod";\n')).toEqual([
      { path: "packages/kernel/src/a.ts", line: 3, specifier: "zod" },
    ]);
  });
});
