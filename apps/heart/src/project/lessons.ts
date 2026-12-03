import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** Project lessons live in a standard Claude Code rules file, so they work with or without BOROS. */
export const LESSONS_FILE = ".claude/rules/lessons.md";

const HEADER = `# Lessons learned

Short rules learned while working on this project. Keep each one specific and actionable; remove it when it is no
longer true.
`;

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
