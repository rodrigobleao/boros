#!/usr/bin/env node
// Lessons by area (HEART-178): move .claude/rules/lessons.md into the area files of .claude/rules/lessons/, and check
// that every lesson is present exactly once. The work is in apps/heart/src/project/lesson-areas-migrate.ts.
//
//   node scripts/split-lessons.mjs migrate [project]   move the single file's lessons into the area files
//   node scripts/split-lessons.mjs check <old-file>    every lesson of <old-file> is in exactly one lesson file
//
// To check against the file as the default branch held it:
//   git show origin/main:.claude/rules/lessons.md > "$TMPDIR/lessons.md" && node scripts/split-lessons.mjs check "$TMPDIR/lessons.md"
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";

const root = join(import.meta.dirname, "..");
const args = process.argv.slice(2).map((a, i) => (i === 1 && process.argv[2] === "check" ? resolve(a) : a));
const run = spawnSync(
  process.execPath,
  ["--import", "tsx", join(root, "apps/heart/src/project/lesson-areas-migrate.ts"), ...args],
  { cwd: join(root, "apps/heart"), stdio: "inherit" },
);
process.exit(run.status ?? 1);
