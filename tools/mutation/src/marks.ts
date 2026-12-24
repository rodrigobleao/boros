import { MIN_REASON_WORDS } from "./constants.ts";

/**
 * The kinds of line that no test can see go wrong: a flag that only silences, an encoding that
 * changes nothing, a duration that no test may wait for, an order that only decides which is
 * asked first, and a second fence where the first is tested. There is no kind for the types: a
 * line that is there for the compiler is made needless by a type that says what is true.
 */
export const KINDS = ["quiet", "encoding", "duration", "order", "fence"] as const;

export type Kind = (typeof KINDS)[number];

/**
 * A line of code that says, in a comment right above it, that no test can see it go wrong, and
 * why: with the kind of line it is, or with none that this tool knows.
 */
export type Unobservable = {
  readonly line: number;
  readonly reason: string;
  readonly kind: Kind | undefined;
};

/**
 * The comment that says it. It stands alone on its line, so that it is a comment for sure and not
 * a piece of text that looks like one.
 */
const SAYS_SO = /^\s*\/\/ unobservable: (.+)$/;

/** The kind of line, before the reason: `fence: the address is refused before`. */
const NAMES_ITS_KIND = /^([a-z]+): (.*)/;

const COMMENT_ALONE = /^\s*\/\//;

const WORD_BREAK = /\s+/;

/**
 * The lines of a file that say no test can see them go wrong. The comment is right above the line,
 * and may go on over more lines of comment. One that names its kind and gives no reason worth the
 * name marks nothing: the line is tried like any other. One that names no kind is answered with
 * none, and the work is refused for it.
 */
export function unobservableIn(text: string): Unobservable[] {
  const lines = text.split("\n");
  return lines.flatMap((line, index) => {
    const said = SAYS_SO.exec(line)?.[1];
    if (said === undefined) return [];
    const reason = said.trim();
    const [, named, why = ""] = NAMES_ITS_KIND.exec(said) ?? [];
    const kind = KINDS.find((known) => known === named);
    if (kind !== undefined && why.split(WORD_BREAK).filter(Boolean).length < MIN_REASON_WORDS) return [];
    let below = index + 1;
    while (COMMENT_ALONE.test(lines[below] ?? "")) below += 1;
    return [{ line: below + 1, reason, kind }];
  });
}
