import { clipTo } from "../agent/ask-runtime.ts";
import type { Workspaces } from "../ports.ts";
import type { ProjectConfig } from "../project/project.ts";

export const GUIDE_FILES = ["AGENTS.md", "CLAUDE.md"];

// why: a review brief may hold every part at its own limit, and a brief that is too long never starts; held by "parses as a run request with every part of it as long as it may be"
const MAX_COMMENT_RULE_CHARS = 1_500;

const WORD_FOR_A_COMMENT = /\bcomment(?:s|ed|ing)?\b/i;
const LIST_ITEM_START = /^\s*(?:[-*+]|\d+[.)])\s/;
const HEADING = /^ {0,3}#{1,6}\s/;
const CODE_FENCE = /^\s*(?:```|~~~)/;

export type CommentRule = { readonly guideFile: string; readonly text: string };

function splitIntoParagraphsAndListItems(guide: string): string[] {
  let block: string[] = [];
  const blocks = [block];
  let insideCode = false;
  for (const line of guide.split(/\r?\n/)) {
    const isFence = CODE_FENCE.test(line);
    if (isFence) insideCode = !insideCode;
    const isProse = !(isFence || insideCode || HEADING.test(line) || line.trim() === "");
    if (!isProse || LIST_ITEM_START.test(line)) {
      block = [];
      blocks.push(block);
    }
    if (isProse) block.push(line);
  }
  return blocks.map((lines) => lines.join("\n").trim());
}

export function extractCommentRule(guide: string): string | undefined {
  const speaking = splitIntoParagraphsAndListItems(guide).filter((block) => WORD_FOR_A_COMMENT.test(block));
  return speaking.length === 0 ? undefined : clipTo(speaking.join("\n\n"), MAX_COMMENT_RULE_CHARS);
}

export async function readCommentRuleOfTrunkGuide(
  workspaces: Pick<Workspaces, "trunkFile">,
  project: ProjectConfig,
): Promise<CommentRule | undefined> {
  for (const guideFile of GUIDE_FILES) {
    const guide = (await workspaces.trunkFile(project, guideFile)) ?? "";
    if (guide.trim() === "") continue;
    const text = extractCommentRule(guide);
    return text === undefined ? undefined : { guideFile, text };
  }
  return undefined;
}

export function describeCommentRule(rule: CommentRule | undefined, whatItAsks: string): string {
  if (rule === undefined) return "";
  return `What this project says of comments, from the ${rule.guideFile} of its trunk:\n\n${rule.text}\n\n${whatItAsks}`;
}
