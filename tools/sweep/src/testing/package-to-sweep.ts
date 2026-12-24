import type { TableOfNames } from "@boros/mutation/proof/table.ts";

export const TEXT_BEFORE_SWEEP: Record<string, string> = {
  "packages/a/src/text.ts": [
    "/** Cuts a text. */",
    "export function clip(text: string, at: number): string {",
    "  // the width of a cut",
    "  const width = at;",
    "  return { width }.width > 0 ? text.slice(0, width) : text;",
    "}",
    "",
    "export type Port = Readonly<{ append(line: string): void; size: number }>;",
    "",
    "export const port: Port = { append: (line) => void clip(line, 1), size: 1 }; // a port",
    "",
  ].join("\n"),
  "packages/b/src/use.ts": [
    'import { clip, clip as cut, port } from "../../a/src/text.ts";',
    "",
    "// a comment of a package the table does not sweep",
    'export const shown = clip("abc", 2) + cut("x", 1) + "clip";',
    'port.append("x");',
    "const { append } = port;",
    "export { append };",
    "",
  ].join("\n"),
};

export const TEXT_AFTER_SWEEP: Record<string, string> = {
  "packages/a/src/text.ts": [
    "export function cutTextToWidth(text: string, widthOfCut: number): string {",
    "  const widthOfText = widthOfCut;",
    "  return { width: widthOfText }.width > 0 ? text.slice(0, widthOfText) : text;",
    "}",
    "",
    "export type Port = Readonly<{ appendLine(line: string): void; size: number }>;",
    "",
    "export const port: Port = { appendLine: (line) => void cutTextToWidth(line, 1), size: 1 };",
    "",
  ].join("\n"),
  "packages/b/src/use.ts": [
    'import { cutTextToWidth, cutTextToWidth as cut, port } from "../../a/src/text.ts";',
    "",
    "// a comment of a package the table does not sweep",
    'export const shown = cutTextToWidth("abc", 2) + cut("x", 1) + "clip";',
    'port.appendLine("x");',
    "const { appendLine: append } = port;",
    "export { append };",
    "",
  ].join("\n"),
};

export const TABLE_OF_PACKAGE: TableOfNames = {
  prefixes: ["packages/a/"],
  rows: [
    { file: "packages/a/src/text.ts", name: "clip", to: "cutTextToWidth" },
    { file: "packages/a/src/text.ts", name: "at", within: "clip", to: "widthOfCut" },
    { file: "packages/a/src/text.ts", name: "width", within: "clip", to: "widthOfText" },
    { file: "packages/a/src/text.ts", name: "append", within: "Port", to: "appendLine" },
  ],
};
