import { readFileSync, writeFileSync } from "node:fs";
import { unlessNothingThere } from "./absent.ts";
import { MODULE } from "./mutant.ts";

/** The function that the marked code calls to say that a scope ran. No file of the repository has a name like it. */
const MARK = "__borosReached";

/** What starts a file that the system runs as a program. Nothing may come before that line. */
const PROGRAM_LINE = "#!";

/**
 * What says, in the file where the marks are kept, that a scope of a file ran. A file is named by
 * its place in the list of the files that are tried.
 */
export function reachKey(file: number, scope: number): string {
  return `${file}:${scope}`;
}

/**
 * The code that goes at the top of a marked file. It is one function, declared in the way that is
 * there before any line of the file runs, so a module that is called while it is still loading
 * finds it. It writes each scope once for each program that runs it: a test, or a program that a
 * test started, which shares nothing with the test but the files of the disk.
 */
function opening(file: number, marks: string): string {
  const seen = `globalThis.${MARK}Already`;
  return [
    `function ${MARK}(scope) {`,
    `const key = ${JSON.stringify(`${file}:`)} + scope;`,
    `const seen = (${seen} ??= new Set());`,
    "if (seen.has(key)) return;",
    "seen.add(key);",
    `try { process.getBuiltinModule("node:fs").appendFileSync(${JSON.stringify(marks)}, key + "\\n"); } catch {}`,
    "}",
    `${MARK}(${MODULE});`,
  ].join(" ");
}

/**
 * The text of a file with a mark at the start of each of the given scopes, and one for the file
 * itself. Run in place of the file, it does what the file does, and writes in `marks` which scopes
 * ran. No line is added, so what a failing test says of a line is still true.
 */
export function marked(text: string, scopes: readonly number[], file: number, marks: string): string {
  const inside = [...new Set(scopes)].filter((scope) => scope !== MODULE).sort((one, other) => other - one);
  const withMarks = inside.reduce(
    (soFar, scope) => `${soFar.slice(0, scope)} ${MARK}(${scope});${soFar.slice(scope)}`,
    text,
  );
  return withTop(withMarks, opening(file, marks));
}

/** A text with code put in front of its first line, or of its second when the first names the program that runs it. */
function withTop(text: string, top: string): string {
  if (!text.startsWith(PROGRAM_LINE)) return `${top} ${text}`;
  const firstLineEnds = text.indexOf("\n") + 1;
  return `${text.slice(0, firstLineEnds)}${top} ${text.slice(firstLineEnds)}`;
}

/** What a file is made to do first in the control of its tests: fail, whoever loads it. */
const BREAKS =
  'throw new Error("boros-mutation: this file is broken at its top, and a test that loads it has to fail");';

/** The text of a file that fails as soon as it is loaded, on no line of its own: what its tests have to notice first. */
export function brokenAtTop(text: string): string {
  return withTop(text, BREAKS);
}

/** The scopes that ran since the marks were last forgotten: none when no mark was written. */
export function reached(marks: string): Set<string> {
  return unlessNothingThere(
    () => new Set(readFileSync(marks, "utf8").split("\n").filter(Boolean)),
    new Set<string>(),
  );
}

export function forget(marks: string): void {
  writeFileSync(marks, "");
}
