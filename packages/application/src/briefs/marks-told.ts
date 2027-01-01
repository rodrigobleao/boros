import type { MarkLeft } from "../ports.ts";

export const PUT_ON_THE_TRUNK = "The work is in this folder, put on top of the trunk as it is now.";

export const SETTLE_BOTH_VERSIONS = [
  "Where both changed the same lines, the file holds both versions, between lines that start with <<<<<<<, ======= and >>>>>>>.",
  "Make each of those files right: keep what the trunk did and what this request asks for, and leave none of those lines behind. Then make the checks pass.",
].join("\n");

export const SETTLE_EACH = `${PUT_ON_THE_TRUNK} ${SETTLE_BOTH_VERSIONS}`;

export const LINES_THAT_HOLD_MARKS =
  "These lines hold such a mark, and those files may hold more of them than are listed:";

export function listLinesThatHoldMarks(marks: readonly MarkLeft[]): string[] {
  return marks.map(({ path, line, text }) => `${path}, line ${line}: ${text}`);
}
