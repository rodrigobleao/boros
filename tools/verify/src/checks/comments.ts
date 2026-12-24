import type { Finding } from "../finding.ts";
import type { ParsedSourceFile } from "../typescript-parser.ts";
import { FOLDER_OF_LINT_RULES } from "./file-kinds.ts";
import { NAMES_NOT_COMMENTS_SKILL_PATH } from "./skill.ts";
import { isCommentToken, lineOfPosition, scanTokensKeepingComments } from "./source-tokens.ts";

const MARK_THE_MUTATION_GATE_READS = "// unobservable: ";
const MARK_THE_LINT_FIXTURE_TEST_READS = "// expect: ";

export const WHY_LINE_OPENING = "// why:";

function isMarkFollowedByText(commentText: string, mark: string): boolean {
  return commentText.startsWith(mark) && commentText.slice(mark.length).trim() !== "";
}

function isCommentReadByProgram(commentText: string, path: string): boolean {
  return (
    isMarkFollowedByText(commentText, MARK_THE_MUTATION_GATE_READS) ||
    (path.startsWith(FOLDER_OF_LINT_RULES) &&
      isMarkFollowedByText(commentText, MARK_THE_LINT_FIXTURE_TEST_READS))
  );
}

export function isCommentKeptInSweptCode(commentText: string, path: string): boolean {
  return commentText.startsWith(WHY_LINE_OPENING) || isCommentReadByProgram(commentText, path);
}

export function commentFindings(file: ParsedSourceFile): Finding[] {
  return scanTokensKeepingComments(file)
    .filter(isCommentToken)
    .map((token) => ({
      text: file.text.slice(token.start, token.end),
      line: lineOfPosition(file.text, token.start),
    }))
    .filter((comment) => !isCommentKeptInSweptCode(comment.text, file.path))
    .map((comment) => ({
      rule: "boros/no-comment",
      where: `${file.path}:${comment.line}`,
      problem: "This is a comment, and code that was swept carries none.",
      fix: `Say it in a name, in a test, in the contract suite of a port or in docs/architecture.md, as ${NAMES_NOT_COMMENTS_SKILL_PATH} tells under "Removing a comment".`,
    }));
}
