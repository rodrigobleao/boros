import * as fc from "fast-check";
import type { AddedLine } from "../keys/added-lines.ts";
import type { KeyKind } from "../keys/formats.ts";

export type SideOfLine = "added" | "removed" | "context";
export type TextOfLine = Readonly<{ text: string; keyKind?: KeyKind }>;
export type LineOfHunk = TextOfLine & Readonly<{ side: SideOfLine }>;
export type GeneratedAddedLine = AddedLine & Readonly<{ keyKind: KeyKind | undefined }>;
type Hunk = Readonly<{ gap: number; section: string; lines: readonly LineOfHunk[] }>;
type FileOfPatch = Readonly<{ path: string; hunks: readonly Hunk[]; endsWithoutNewline: boolean }>;

export type GeneratedPatch = Readonly<{
  text: string;
  added: readonly GeneratedAddedLine[];
  notAdded: readonly LineOfHunk[];
}>;

export const PATHS_OF_PATCHES: readonly string[] = [
  "src/model.ts",
  "docs/with space.md",
  "café/naïve.ts",
  'say "hi".txt',
  "back\\slash.txt",
  "tab\tin name.txt",
  "b/inside a folder named b.ts",
];

const MARK_OF_SIDE: Readonly<Record<SideOfLine, string>> = { added: "+", removed: "-", context: " " };

export const plainLineText: fc.Arbitrary<TextOfLine> = fc
  .oneof(
    fc.string({ unit: fc.constantFrom(..."abc xyz.;=(){}"), maxLength: 30 }),
    fc.constantFrom(
      "",
      "++ b/another.ts",
      "-- a/another.ts",
      "@@ -1,2 +1,2 @@",
      "\\ No newline at end of file",
    ),
  )
  .map((text) => ({ text }));

function isQuotedByGit(path: string): boolean {
  return [...path].some((char) => char === '"' || char === "\\" || char < " " || char > "~");
}

function utf8BytesOf(char: string): string[] {
  return encodeURIComponent(char)
    .split("%")
    .slice(1)
    .map((hex) => String.fromCharCode(Number.parseInt(hex, 16)));
}

function quotedByGit(path: string): string {
  const escapes: Record<string, string> = { '"': '\\"', "\\": "\\\\", "\t": "\\t", "\n": "\\n" };
  const body = [...path]
    .flatMap((char) => (char > "~" ? utf8BytesOf(char) : [char]))
    .map(
      (char) =>
        escapes[char] ??
        (char < " " || char > "~" ? `\\${char.charCodeAt(0).toString(8).padStart(3, "0")}` : char),
    )
    .join("");
  return `"${body}"`;
}

export function pathAsGitWritesIt(side: "a" | "b", path: string): string {
  return isQuotedByGit(path) ? quotedByGit(`${side}/${path}`) : `${side}/${path}`;
}

function pathOfHeaderAsGitWritesIt(side: "a" | "b", path: string): string {
  const written = pathAsGitWritesIt(side, path);
  return written.includes(" ") ? `${written}\t` : written;
}

function rangeOfSide(start: number, count: number): string {
  const shown = count === 0 ? start - 1 : start;
  return count === 1 ? `${shown}` : `${shown},${count}`;
}

function writeFileOfPatch(file: FileOfPatch, added: GeneratedAddedLine[], notAdded: LineOfHunk[]): string[] {
  const written = [
    `diff --git ${pathAsGitWritesIt("a", file.path)} ${pathAsGitWritesIt("b", file.path)}`,
    "index 1111111..2222222 100644",
    `--- ${pathOfHeaderAsGitWritesIt("a", file.path)}`,
    `+++ ${pathOfHeaderAsGitWritesIt("b", file.path)}`,
  ];
  let oldLine = 1;
  let newLine = 1;
  for (const hunk of file.hunks) {
    oldLine += hunk.gap;
    newLine += hunk.gap;
    const oldCount = hunk.lines.filter((line) => line.side !== "added").length;
    const newCount = hunk.lines.filter((line) => line.side !== "removed").length;
    written.push(
      `@@ -${rangeOfSide(oldLine, oldCount)} +${rangeOfSide(newLine, newCount)} @@${hunk.section}`,
    );
    for (const line of hunk.lines) {
      written.push(`${MARK_OF_SIDE[line.side]}${line.text}`);
      if (line.side === "added")
        added.push({
          file: { kind: "named", path: file.path },
          line: newLine,
          text: line.text,
          keyKind: line.keyKind,
        });
      else notAdded.push(line);
      if (line.side !== "removed") newLine += 1;
      if (line.side !== "added") oldLine += 1;
    }
  }
  if (file.endsWithoutNewline) written.push("\\ No newline at end of file");
  return written;
}

function writePatch(files: readonly FileOfPatch[]): GeneratedPatch {
  const added: GeneratedAddedLine[] = [];
  const notAdded: LineOfHunk[] = [];
  const lines = files.flatMap((file) => writeFileOfPatch(file, added, notAdded));
  return { text: `${lines.join("\n")}\n`, added, notAdded };
}

export function patchWithLines(textOfLine: fc.Arbitrary<TextOfLine>): fc.Arbitrary<GeneratedPatch> {
  const lineOfHunk = fc
    .tuple(fc.constantFrom<SideOfLine>("added", "removed", "context"), textOfLine)
    .map(([side, line]): LineOfHunk => ({ ...line, side }));
  const hunk = fc.record({
    gap: fc.nat({ max: 5 }),
    section: fc.constantFrom("", " export function model() {"),
    lines: fc.array(lineOfHunk, { minLength: 1, maxLength: 6 }),
  });
  const file = fc.record({
    path: fc.constantFrom(...PATHS_OF_PATCHES),
    hunks: fc.array(hunk, { minLength: 1, maxLength: 3 }),
    endsWithoutNewline: fc.boolean(),
  });
  return fc.array(file, { minLength: 1, maxLength: 3 }).map(writePatch);
}
