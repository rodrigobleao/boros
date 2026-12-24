import { isCommentKeptInSweptCode } from "@boros/verify/checks/comments.ts";
import {
  isCommentToken,
  type SourceToken,
  scanTokensKeepingComments,
} from "@boros/verify/checks/source-tokens.ts";
import type { ParsedSourceFile } from "@boros/verify/typescript-parser.ts";

const LINE_BREAK = "\n";
const ONLY_BLANKS = /^[ \t]*$/;
const SPACE_BETWEEN_TOKENS = " ";

export function commentsTakenOut(file: ParsedSourceFile): SourceToken[] {
  return scanTokensKeepingComments(file)
    .filter(isCommentToken)
    .filter((token) => !isCommentKeptInSweptCode(file.text.slice(token.start, token.end), file.path));
}

function textOutsideCommentWithin(text: string, comment: SourceToken) {
  const lineStart = text.lastIndexOf(LINE_BREAK, comment.start - 1) + 1;
  const breakAfter = text.indexOf(LINE_BREAK, comment.end);
  const lineEnd = breakAfter === -1 ? text.length : breakAfter;
  return {
    lineStart,
    lineEnd,
    standsAlone:
      ONLY_BLANKS.test(text.slice(lineStart, comment.start)) &&
      ONLY_BLANKS.test(text.slice(comment.end, lineEnd)),
    isLast: breakAfter === -1,
  };
}

function takeOutComment(text: string, comment: SourceToken): string {
  const { lineStart, lineEnd, standsAlone, isLast } = textOutsideCommentWithin(text, comment);
  if (standsAlone) return `${text.slice(0, lineStart)}${text.slice(isLast ? lineEnd : lineEnd + 1)}`;
  const commentText = text.slice(comment.start, comment.end);
  const keepsLineApart = commentText.includes(LINE_BREAK) ? LINE_BREAK : SPACE_BETWEEN_TOKENS;
  return `${text.slice(0, comment.start)}${keepsLineApart}${text.slice(comment.end)}`;
}

export function textWithoutComments(file: ParsedSourceFile): string {
  return [...commentsTakenOut(file)].reverse().reduce(takeOutComment, file.text);
}
