import { MIN_REASON_WORDS } from "./constants.ts";

/** A line of code that says, in a comment right above it, that no test can see it go wrong, and why. */
export type Unobservable = { readonly line: number; readonly reason: string };

/**
 * The comment that says it. It stands alone on its line, so that it is a comment for sure and not
 * a piece of text that looks like one.
 */
const SAYS_SO = /^\s*\/\/ unobservable: (.+)$/;

const COMMENT_ALONE = /^\s*\/\//;

/**
 * The lines of a file that say no test can see them go wrong. The comment is right above the line,
 * and may go on over more lines of comment. One that gives no reason worth the name marks nothing:
 * the line is tried like any other.
 */
export function unobservableIn(text: string): Unobservable[] {
  const lines = text.split("\n");
  return lines.flatMap((line, index) => {
    const reason = SAYS_SO.exec(line)?.[1]?.trim() ?? "";
    if (reason.split(/\s+/).filter(Boolean).length < MIN_REASON_WORDS) return [];
    let below = index + 1;
    while (COMMENT_ALONE.test(lines[below] ?? "")) below += 1;
    return [{ line: below + 1, reason }];
  });
}
