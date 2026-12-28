import type { MarkLeft } from "../ports.ts";

export function listLinesThatHoldMarks(marks: readonly MarkLeft[]): string[] {
  return marks.map(({ path, line, text }) => `${path}, line ${line}: ${text}`);
}
