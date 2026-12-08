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

const counts = (lines: string[]): Map<string, number> => {
  const map = new Map<string, number>();
  for (const line of lines) map.set(line, (map.get(line) ?? 0) + 1);
  return map;
};

/**
 * Whether a branch's change of the lessons file is only what the heart added in its own lessons commits
 * (`heartDiffs`). `branchDiff` is the branch's diff of the file against its merge base and `content` the file on the
 * branch now. The branch removes no line, adds no line the heart did not add, and still holds every line the heart
 * added (a line the default branch also gained since, such as the file's header, need not be in `branchDiff`).
 */
export function onlyHeartLessons(branchDiff: string, heartDiffs: string[], content: string): boolean {
  const branch = diffLines(branchDiff);
  if (branch.removed.length > 0) return false;
  // A retried card can get the same lesson from several of the heart's commits (a fang may have dropped it between
  // runs): a line counts as many times as one commit added it, not the sum over commits.
  const heart = new Map<string, number>();
  for (const d of heartDiffs)
    for (const [line, n] of counts(diffLines(d).added)) heart.set(line, Math.max(heart.get(line) ?? 0, n));
  const added = counts(branch.added);
  for (const [line, n] of added) if (n > (heart.get(line) ?? 0)) return false;
  const present = counts(content.split("\n"));
  for (const [line, n] of heart) if ((present.get(line) ?? 0) < n) return false;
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
