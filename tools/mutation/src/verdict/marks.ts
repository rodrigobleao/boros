import { MIN_REASON_WORDS } from "../constants.ts";

export const KINDS = ["quiet", "encoding", "duration", "order", "fence"] as const;

export type Kind = (typeof KINDS)[number];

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

const NAMES_ITS_KIND = /^([a-z]+): (.*)/;

const COMMENT_ALONE = /^\s*\/\//;

const WORD_BREAK = /\s+/;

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
