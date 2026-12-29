import { SyntaxKind } from "typescript/ast";
import type { Finding } from "../finding.ts";
import { MEASUREMENTS_PATH } from "../shared/measurement-anchors.ts";
import {
  isCommentToken,
  lineOfPosition,
  type SourceToken,
  scanTokensKeepingComments,
} from "../shared/source-tokens.ts";
import type { ParsedSourceFile } from "../typescript-parser.ts";
import { WHY_LINE_OPENING } from "./comments.ts";
import type { TitlesOfTests } from "./test-titles.ts";

export const MAX_WHY_REASON_CHARS = 200;

const WHY_LINE_FORM =
  /^\/\/ why: (?<reason>\S.*); (?:held by "(?<testName>.+)"|measured in docs\/measurements\.md#(?<anchor>[^\s"]+))$/;

const NAME_OF_NAMED_CONSTANT = /^[A-Z][A-Z0-9_]*$/;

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

function isRightAboveNamedConstant(
  file: ParsedSourceFile,
  tokens: readonly SourceToken[],
  commentIndex: number,
): boolean {
  const firstCodeIndex = commentIndex + 2;
  const constIndex =
    tokens[firstCodeIndex]?.kind === SyntaxKind.ExportKeyword ? firstCodeIndex + 1 : firstCodeIndex;
  const nameToken = tokens[constIndex + 1];
  return (
    tokens[constIndex]?.kind === SyntaxKind.ConstKeyword &&
    nameToken !== undefined &&
    NAME_OF_NAMED_CONSTANT.test(file.text.slice(nameToken.start, nameToken.end))
  );
}

function refuseWhyLineOfWrongForm(where: string): Finding {
  return {
    rule: "boros/why-line-form",
    where,
    problem: `A line that starts "${WHY_LINE_OPENING}" reads exactly: // why: <one sentence of at most ${MAX_WHY_REASON_CHARS} characters>; held by "<the name of a test>". Right above a named constant it may end instead: ; measured in ${MEASUREMENTS_PATH}#<the anchor of a heading>.`,
    fix: "Write the reason, and the name of the test or the anchor of the measurement, in exactly that form, on one line.",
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

function refuseReasonHeldByConditionalTest(where: string, testName: string): Finding {
  return {
    rule: "boros/why-line-test",
    where,
    problem: `The test named "${testName}" runs only on some machines: it stands under skipIf or runIf.`,
    fix: "Name a test that runs on every machine, or move the test that holds the reason out of its conditional group.",
  };
}

function refuseMeasuredReasonAwayFromConstant(where: string): Finding {
  return {
    rule: "boros/why-line-constant",
    where,
    problem: `A reason that is measured in ${MEASUREMENTS_PATH} is accepted only on the line right above the declaration of a named constant, an UPPER_SNAKE_CASE const.`,
    fix: 'Anywhere else a reason needs its test: end the line with held by "<the name of a test>", naming a test that fails when the code is made the simpler way, or give the measured value a named constant and put the line right above it.',
  };
}

function refuseReasonWhenMeasurementsAreMissing(where: string): Finding {
  return {
    rule: "boros/why-line-measurement",
    where,
    problem: `${MEASUREMENTS_PATH} was not found, so no measurement can hold this reason.`,
    fix: `Write the measurement under a heading of ${MEASUREMENTS_PATH} and point this line at that heading. A number that was never measured gets no reason line: delete the line.`,
  };
}

function refuseMeasuredReasonWithoutHeading(where: string, anchor: string): Finding {
  return {
    rule: "boros/why-line-measurement",
    where,
    problem: `No heading of ${MEASUREMENTS_PATH} gives the anchor "${anchor}".`,
    fix: `Write the measurement under a heading of ${MEASUREMENTS_PATH}, and write the anchor here as GitHub makes it from that heading: lower case, a hyphen for each space, punctuation dropped, and -1, -2 after the anchor of a heading that repeats an earlier one.`,
  };
}

function measurementAnchorFindings(
  where: string,
  anchor: string,
  anchorsOfMeasurements: ReadonlySet<string> | undefined,
): Finding[] {
  if (anchorsOfMeasurements === undefined) return [refuseReasonWhenMeasurementsAreMissing(where)];
  if (anchorsOfMeasurements.has(anchor)) return [];
  return [refuseMeasuredReasonWithoutHeading(where, anchor)];
}

function heldByTestFindings(where: string, testName: string, titles: TitlesOfTests): Finding[] {
  if (titles.alwaysRun.has(testName)) return [];
  if (titles.runOnACondition.has(testName)) return [refuseReasonHeldByConditionalTest(where, testName)];
  return [refuseWhyLineWithoutTest(where, testName)];
}

export function whyLineFindings(
  file: ParsedSourceFile,
  readTitlesOfTests: () => TitlesOfTests,
  readAnchorsOfMeasurements: () => ReadonlySet<string> | undefined,
): Finding[] {
  const tokens = scanTokensKeepingComments(file);
  return tokens.flatMap((token, tokenIndex) => {
    const tokenText = file.text.slice(token.start, token.end);
    if (!tokenText.startsWith(WHY_LINE_OPENING)) return [];
    const where = `${file.path}:${lineOfPosition(file.text, token.start)}`;
    const { reason = "", testName = "", anchor } = WHY_LINE_FORM.exec(tokenText)?.groups ?? {};
    if (reason === "" || reason.length > MAX_WHY_REASON_CHARS) return [refuseWhyLineOfWrongForm(where)];
    if (!standsAloneRightAboveCode(tokens, tokenIndex)) return [refuseWhyLineOutOfPlace(where)];
    if (anchor !== undefined) {
      if (!isRightAboveNamedConstant(file, tokens, tokenIndex)) {
        return [refuseMeasuredReasonAwayFromConstant(where)];
      }
      return measurementAnchorFindings(where, anchor, readAnchorsOfMeasurements());
    }
    return heldByTestFindings(where, testName, readTitlesOfTests());
  });
}
