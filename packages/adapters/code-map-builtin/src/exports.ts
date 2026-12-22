/**
 * The names that a TypeScript or JavaScript file exports, read with no compiler. The reading is
 * strict and goes by lines: a line counts only when `export` is the very first thing on it, and
 * only in the few forms below.
 *
 * What this reading does not see:
 * - what leaves a file the older way, through `module.exports`, `exports.name` or `export =`;
 * - names taken apart on the way out, as in `export const { a, b } = both`, and every name after
 *   the first in `export const a = 1, b = 2`;
 * - an export that does not start its line: one inside a namespace or a `declare module` block, or
 *   one that follows other code on the same line;
 * - the names behind `export * from`: the star is given as it is, since the other file is not read;
 * - a name of a list that has a comment between `/*` marks beside it, or that is written between
 *   quotes, and a whole list that holds a brace, as a comment inside it may.
 *
 * And what it sees that is not there: a line that starts with `export` inside a text between
 * backticks, or inside a comment of several lines, is read as code.
 */

/** `export const name`, `export async function name`, `export declare abstract class Name`, and the like. */
const DECLARED =
  /^export\s+(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(?:function\s*\*\s*|(?:function|class|const\s+enum|const|let|var|type|interface|enum|namespace)\s+)([\p{L}_$][\p{L}\p{N}_$]*)/gmu;

/**
 * `export { a, b as c }` and `export type { A }`, with or without `from`, on one line or on several.
 * A list holds no brace: so a list that never closes is given up at the next one that opens, and a
 * file of many such lines is still read in one pass.
 */
const LISTED = /^export\s+(?:type\s+)?\{([^{}]*)\}/gmu;

/** One name of such a list: `a`, `type A`, `a as b`. What leaves the file is the last name. */
const LISTED_NAME = /^(?:type\s+)?(?:[\p{L}_$][\p{L}\p{N}_$]*\s+as\s+)?([\p{L}_$][\p{L}\p{N}_$]*)$/u;

/** A comment that ends its line, which a list written on several lines may carry. */
const LINE_COMMENT = /\/\/[^\n]*/g;

/** `export * from`, and `export * as name from`. */
const EVERYTHING = /^export\s+\*(?:\s+as\s+([\p{L}_$][\p{L}\p{N}_$]*))?\s+from\b/gmu;

/** How everything that another file exports is shown, when it is passed on without a name. */
const STAR = "*";

/** `export default`, whatever follows it. */
const BY_DEFAULT = /^export\s+default\b/m;

/** The names in the braces of a list. A part of it that is not a name in a known form gives none. */
function namesIn(list: string): string[] {
  return list
    .replaceAll(LINE_COMMENT, "")
    .split(",")
    .flatMap((name) => LISTED_NAME.exec(name.trim())?.[1] ?? []);
}

/** The names that a file exports, each one once, in the order of the characters. */
export function exportedNames(source: string): string[] {
  const declared = [...source.matchAll(DECLARED)].flatMap((found) => found[1] ?? []);
  const listed = [...source.matchAll(LISTED)].flatMap((found) => namesIn(found[1] ?? ""));
  const everything = [...source.matchAll(EVERYTHING)].map((found) => found[1] ?? STAR);
  const byDefault = BY_DEFAULT.test(source) ? ["default"] : [];
  return [...new Set([...declared, ...listed, ...everything, ...byDefault])].sort();
}
