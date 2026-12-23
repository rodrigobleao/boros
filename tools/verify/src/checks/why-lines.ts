import { SyntaxKind } from "typescript/ast";
import type { Finding } from "../finding.ts";
import type { ParsedSourceFile } from "../typescript-parser.ts";
import { WHY_LINE_OPENING } from "./comments.ts";
import {
  isCommentToken,
  lineOfPosition,
  type SourceToken,
  scanTokensKeepingComments,
} from "./source-tokens.ts";

export const MAX_WHY_REASON_CHARS = 200;

const WHY_LINE_FORM = /^\/\/ why: (\S.*); held by "(.+)"$/;

const KINDS_THAT_ARE_NOT_CODE = new Set<SyntaxKind>([
  SyntaxKind.NewLineTrivia,
  SyntaxKind.SingleLineCommentTrivia,
  SyntaxKind.MultiLineCommentTrivia,
]);

function standsAloneRightAboveCode(tokens: readonly SourceToken[], commentIndex: number): boolean {
  const tokenBefore = tokens[commentIndex - 1];
  const tokenTwoBefore = tokens[commentIndex - 2];
  const tokenTwoAfter = tokens[commentIndex + 2];
  const startsItsLine = tokenBefore === undefined || tokenBefore.kind === SyntaxKind.NewLineTrivia;
  const isBelowComment = tokenTwoBefore !== undefined && isCommentToken(tokenTwoBefore);
  const isAboveCode = tokenTwoAfter !== undefined && !KINDS_THAT_ARE_NOT_CODE.has(tokenTwoAfter.kind);
  return startsItsLine && !isBelowComment && isAboveCode;
}

function refuseWhyLineOfWrongForm(where: string): Finding {
  return {
    rule: "boros/why-line-form",
    where,
    problem: `A line that starts "${WHY_LINE_OPENING}" reads exactly: // why: <one sentence of at most ${MAX_WHY_REASON_CHARS} characters>; held by "<the name of a test>".`,
    fix: "Write the reason and the name of the test in exactly that form, on one line.",
  };
}

function refuseWhyLineOutOfPlace(where: string): Finding {
  return {
    rule: "boros/why-line-place",
    where,
    problem: `A "${WHY_LINE_OPENING}" line stands alone on its line, right above the code it explains, with no comment above or below it.`,
    fix: "Keep the reason to this one line and put it on the line right above the code.",
  };
}

function refuseWhyLineWithoutTest(where: string, testName: string): Finding {
  return {
    rule: "boros/why-line-test",
    where,
    problem: `The test named "${testName}" was not found among the tests that run.`,
    fix: "The reason must be held by a test that fails when the code is made the simpler way: write that test, or name it here exactly as its title is written.",
  };
}

export function whyLineFindings(
  file: ParsedSourceFile,
  readTitlesOfTestsThatRun: () => ReadonlySet<string>,
): Finding[] {
  const tokens = scanTokensKeepingComments(file);
  return tokens.flatMap((token, tokenIndex) => {
    const tokenText = file.text.slice(token.start, token.end);
    if (!tokenText.startsWith(WHY_LINE_OPENING)) return [];
    const where = `${file.path}:${lineOfPosition(file.text, token.start)}`;
    const [, reason = "", testName = ""] = WHY_LINE_FORM.exec(tokenText) ?? [];
    if (reason === "" || reason.length > MAX_WHY_REASON_CHARS) return [refuseWhyLineOfWrongForm(where)];
    if (!standsAloneRightAboveCode(tokens, tokenIndex)) return [refuseWhyLineOutOfPlace(where)];
    if (readTitlesOfTestsThatRun().has(testName)) return [];
    return [refuseWhyLineWithoutTest(where, testName)];
  });
}
