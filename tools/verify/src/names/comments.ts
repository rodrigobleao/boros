import type { Finding } from "../finding.ts";
import { isCommentToken, lineOfPosition, scanTokensKeepingComments } from "../shared/source-tokens.ts";
import type { ParsedSourceFile } from "../typescript-parser.ts";
import { FOLDER_OF_LINT_RULES, FOLDER_OF_PATTERN_RULES } from "./file-kinds.ts";
import { NAMES_NOT_COMMENTS_SKILL_PATH } from "./skill.ts";

const MARK_THE_MUTATION_GATE_READS = "// unobservable: ";
const MARK_THE_LINT_FIXTURE_TEST_READS = "// expect: ";
const MARKS_THE_PATTERN_SCANNER_TEST_READS = ["// ruleid: ", "// ok: "];

export const WHY_LINE_OPENING = "// why:";

function isMarkFollowedByText(commentText: string, mark: string): boolean {
  return commentText.startsWith(mark) && commentText.slice(mark.length).trim() !== "";
}

function isCommentReadByProgram(commentText: string, path: string): boolean {
  return (
    isMarkFollowedByText(commentText, MARK_THE_MUTATION_GATE_READS) ||
    (path.startsWith(FOLDER_OF_LINT_RULES) &&
      isMarkFollowedByText(commentText, MARK_THE_LINT_FIXTURE_TEST_READS)) ||
    (path.startsWith(FOLDER_OF_PATTERN_RULES) &&
      MARKS_THE_PATTERN_SCANNER_TEST_READS.some((mark) => isMarkFollowedByText(commentText, mark)))
  );
}

export function isCommentKeptInSweptCode(commentText: string, path: string): boolean {
  return commentText.startsWith(WHY_LINE_OPENING) || isCommentReadByProgram(commentText, path);
}

type CommentOfFile = Readonly<{ text: string; firstLine: number; lastLine: number }>;

function isCommentOnLineHeld(comment: CommentOfFile, linesHeld: ReadonlySet<number> | undefined): boolean {
  if (linesHeld === undefined) return true;
  return [...linesHeld].some((line) => line >= comment.firstLine && line <= comment.lastLine);
}

export function commentFindings(file: ParsedSourceFile, linesHeld?: ReadonlySet<number>): Finding[] {
  return scanTokensKeepingComments(file)
    .filter(isCommentToken)
    .map((token) => ({
      text: file.text.slice(token.start, token.end),
      firstLine: lineOfPosition(file.text, token.start),
      lastLine: lineOfPosition(file.text, token.end),
    }))
    .filter((comment) => !isCommentKeptInSweptCode(comment.text, file.path))
    .filter((comment) => isCommentOnLineHeld(comment, linesHeld))
    .map((comment) => ({
      rule: "boros/no-comment",
      where: `${file.path}:${comment.firstLine}`,
      problem: "This is a comment, and the code of boros carries none but the kinds a program reads.",
      fix: `Say it in a name, in a test, in the contract suite of a port or in docs/architecture.md, as ${NAMES_NOT_COMMENTS_SKILL_PATH} tells under "Removing a comment".`,
    }));
}
