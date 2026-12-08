import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** Project lessons live in a standard Claude Code rules file, so they work with or without boros. */
export const LESSONS_FILE = ".claude/rules/lessons.md";

const HEADER = `# Lessons learned

Short rules learned while working on this project. Keep each one specific and actionable; remove it when it is no
longer true.
`;

/** The subject of the commit in which the heart adds a card's project lessons to its branch. */
export const lessonsCommit = (cardId: string): string => `docs(${cardId}): lessons learned`;

/** The lines a unified diff adds and removes (headers excluded). */
function diffLines(diff: string): { added: string[]; removed: string[] } {
  const added: string[] = [];
  const removed: string[] = [];
  let inHunk = false;
  for (const line of diff.split("\n")) {
    if (line.startsWith("@@")) inHunk = true;
    else if (line.startsWith("diff ")) inHunk = false;
    else if (inHunk && line.startsWith("+")) added.push(line.slice(1));
    else if (inHunk && line.startsWith("-")) removed.push(line.slice(1));
  }
  return { added, removed };
}

/**
 * Whether a branch's change of the lessons file (`branchDiff`, against its merge base) is only what the heart
 * added in its own lessons commits (`heartDiffs`): no line removed, and every added line one the heart added.
 */
export function onlyHeartLessons(branchDiff: string, heartDiffs: string[]): boolean {
  const branch = diffLines(branchDiff);
  if (branch.removed.length > 0) return false;
  const heart = new Map<string, number>();
  for (const line of heartDiffs.flatMap((d) => diffLines(d).added))
    heart.set(line, (heart.get(line) ?? 0) + 1);
  for (const line of branch.added) {
    const left = heart.get(line) ?? 0;
    if (left === 0) return false;
    heart.set(line, left - 1);
  }
  return true;
}

/** Append lessons to the rules file in a worktree. Returns false when there was nothing new. */
export function appendLessons(worktree: string, cardId: string, lessons: string[]): boolean {
  const file = join(worktree, LESSONS_FILE);
  const current = existsSync(file) ? readFileSync(file, "utf8") : HEADER;
  const fresh = lessons.map((l) => l.trim()).filter((l) => l && !current.includes(l));
  if (fresh.length === 0) return false;
  mkdirSync(dirname(file), { recursive: true });
  const lines = fresh.map((l) => `- ${l} (${cardId})`).join("\n");
  writeFileSync(file, `${current.trimEnd()}\n${current.includes("\n- ") ? "" : "\n"}${lines}\n`);
  return true;
}
