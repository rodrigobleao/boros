import type { Finding } from "../finding.ts";
import { isCommentToken, lineOfPosition, scanTokensKeepingComments } from "../shared/source-tokens.ts";
import type { ParsedSourceFile } from "../typescript-parser.ts";

/** What the compiler, the linter, the coverage and the mutation tools read in a comment as "do not check what follows". */
const WORDS_THAT_TURN_A_CHECK_OFF = [
  "@ts-ignore",
  "@ts-expect-error",
  "@ts-nocheck",
  "biome-ignore",
  "eslint-disable",
  "oxlint-disable",
  "v8 ignore",
  "c8 ignore",
  "istanbul ignore",
  "Stryker disable",
];

function wordThatTurnsACheckOff(commentText: string): string | undefined {
  return WORDS_THAT_TURN_A_CHECK_OFF.find((word) => commentText.includes(word));
}

export function suppressionFindings(file: ParsedSourceFile): Finding[] {
  return scanTokensKeepingComments(file)
    .filter(isCommentToken)
    .flatMap((token) => {
      const word = wordThatTurnsACheckOff(file.text.slice(token.start, token.end));
      return word === undefined ? [] : [{ word, line: lineOfPosition(file.text, token.start) }];
    })
    .map(({ word, line }) => ({
      rule: "boros/no-suppression",
      where: `${file.path}:${line}`,
      problem: `This line turns a check off: ${word}.`,
      fix: "Make the code pass the check. To show that one type is not accepted where another is expected, use expectTypeOf from vitest, which the type check reads. When the check is wrong, change the check in a change of its own.",
    }));
}
