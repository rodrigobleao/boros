import { describe, expect, it } from "vitest";
import { exportedNames } from "../exports.ts";

describe("the names that a file exports", () => {
  it.each([
    ["a constant", "export const MAX_STEPS = 20;", ["MAX_STEPS"]],
    ["a value that may change", "export let current = 1;\nexport var older = 2;", ["current", "older"]],
    ["a function", "export function planOf(answer: unknown) {", ["planOf"]],
    ["a function that waits", "export async function carryOut(app: Application) {", ["carryOut"]],
    [
      "a function that gives values one by one",
      "export function* steps() {}\nexport async function *pages() {}\nexport function*turns() {}",
      ["pages", "steps", "turns"],
    ],
    ["a class", "export class GitWorkspaces implements Workspaces {", ["GitWorkspaces"]],
    ["a class that is only a base", "export abstract class Store {", ["Store"]],
    ["a type", "export type Plan = z.infer<typeof PlanSchema>;", ["Plan"]],
    ["an interface", "export interface Clock {", ["Clock"]],
    ["a list of values with names", "export enum Tier {\n  T0,\n}", ["Tier"]],
    ["a list of values that leaves no code", "export const enum Moment { Before }", ["Moment"]],
    ["a constant whose name starts like such a list", "export const enumerated = [];", ["enumerated"]],
    ["a namespace", "export namespace Shapes {", ["Shapes"]],
    [
      "what is only declared",
      "export declare function load(): void;\nexport declare const VERSION: string;",
      ["VERSION", "load"],
    ],
    [
      "a name in another alphabet, or with a dollar or an underscore",
      "export const façade$_1 = 3;",
      ["façade$_1"],
    ],
  ])("holds %s", (_what, source, names) => {
    expect(exportedNames(source)).toEqual(names);
  });

  it.each([
    ["on one line", "export { planOf, type Plan };", ["Plan", "planOf"]],
    ["under the name it leaves with", "export { inner as outer, type Raw as Cooked };", ["Cooked", "outer"]],
    ["passed on from another file", 'export { git, gitOutput } from "./git.ts";', ["git", "gitOutput"]],
    ["of types alone", 'export type { Bound, GitResult } from "./git.ts";', ["Bound", "GitResult"]],
    [
      "on several lines, with a comma after the last",
      'export {\n  type Brief,\n  BriefSchema,\n  overlap,\n} from "./run-contract.ts";',
      ["Brief", "BriefSchema", "overlap"],
    ],
    [
      "with a comment at the end of a line",
      "export {\n  first, // the one that matters\n  second,\n};",
      ["first", "second"],
    ],
    ["as the default of the file", "export { main as default };", ["default"]],
    ["named like the word for a type", "export { type };", ["type"]],
  ])("holds the names of a list %s", (_how, source, names) => {
    expect(exportedNames(source)).toEqual(names);
  });

  it("holds `default` for whatever a file exports by default", () => {
    expect(exportedNames("export default function main() {}")).toEqual(["default"]);
    expect(exportedNames("const app = {};\nexport default app;\n")).toEqual(["default"]);
  });

  it("holds a star for everything that is passed on from another file, and the name it is passed on under", () => {
    expect(exportedNames('export * from "./ports.ts";')).toEqual(["*"]);
    expect(exportedNames('export * as kernel from "@boros/kernel";')).toEqual(["kernel"]);
  });

  it("holds each name once, in the order of their characters, whatever the order in the file", () => {
    const source = [
      "export function zeta(one: string): string;",
      "export function zeta(one: number): number;",
      "export function zeta(one: unknown) {}",
      'export * from "./a.ts";',
      'export * from "./b.ts";',
      "export const alpha = 1;",
      "export { Beta };",
      "export default alpha;",
    ].join("\n");
    expect(exportedNames(source)).toEqual(["*", "Beta", "alpha", "default", "zeta"]);
  });

  it("reads a file whose lines end the way of another system", () => {
    expect(exportedNames("export const one = 1;\r\nexport {\r\n  two,\r\n};\r\n")).toEqual(["one", "two"]);
  });

  it("holds nothing for a file that exports nothing", () => {
    expect(exportedNames("")).toEqual([]);
    expect(exportedNames("import { z } from 'zod';\nconst local = z.string();\n")).toEqual([]);
  });
});

describe("what the reading of exported names does not see", () => {
  it.each([
    ["what leaves the older way", "module.exports = { load };\nexports.save = save;\nexport = load;"],
    [
      "names taken apart on the way out",
      "export const { first, second } = both;\nexport const [third] = all;",
    ],
    ["an export that does not start its line", "declare module 'x' {\n  export const inner = 1;\n}"],
    ["an export after other code on its line", "const a = 1; export const late = a;"],
    ["a word that only starts like it", "exported = true;\nexportconst = 2;"],
  ])("is %s", (_what, source) => {
    expect(exportedNames(source)).toEqual([]);
  });

  it("is every name after the first of one declaration", () => {
    expect(exportedNames("export const first = 1, second = 2;")).toEqual(["first"]);
  });

  it("is a name of a list that is written between quotes, or that has a comment between marks beside it", () => {
    expect(exportedNames('export { plain, inner as "a name", /* old */ marked, other };')).toEqual([
      "other",
      "plain",
    ]);
  });

  it("is a list that holds a brace, as one with such a comment inside does", () => {
    expect(
      exportedNames("export {\n  first, // see {@link second}\n  second,\n};\nexport { third };"),
    ).toEqual(["third"]);
  });

  it("is a list that never closes, and a file of many of them is read in one pass", () => {
    // No clock is read here. One pass over so many lists takes a moment on the slowest machine; a
    // reading that went to the end of the file again for each list would take minutes on the
    // fastest, far beyond the time limit of a test.
    const unclosed = "export {\n".repeat(200_000);
    expect(exportedNames(`${unclosed}export const last = 1;\n`)).toEqual(["last"]);
  });

  it("is not there, and is seen all the same: a line of a text or of a long comment that starts like an export", () => {
    const source = "const script = `\nexport const inText = 1;\n`;\n/*\nexport function inComment() {}\n*/";
    expect(exportedNames(source)).toEqual(["inComment", "inText"]);
  });
});
