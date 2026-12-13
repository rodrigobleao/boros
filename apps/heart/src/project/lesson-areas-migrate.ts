/**
 * The one-time move of a repository's single lessons file into the area files (HEART-178), and the check that it
 * kept every lesson exactly once. Run through `node scripts/split-lessons.mjs`:
 *
 *   node scripts/split-lessons.mjs migrate [project]   move .claude/rules/lessons.md into .claude/rules/lessons/
 *   node scripts/split-lessons.mjs check <old-file>    every lesson of <old-file> is in exactly one lesson file
 *
 * The area rules are the defaults' (`brain/defaults.d/lessons.yaml`) for the project (default `boros`).
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { lessonsSection } from "@boros/shared";
import YAML from "yaml";
import {
  type AreaRules,
  foldLegacy,
  LESSONS_DIR,
  lessonItems,
  lessonKey,
  nearIdentical,
  projectAreas,
} from "./lesson-areas";

const LEGACY = ".claude/rules/lessons.md";

/** The lesson files of a repository checkout, by repository path. */
export function lessonFiles(root: string): Map<string, string> {
  const files = new Map<string, string>();
  const dir = join(root, LESSONS_DIR);
  if (!existsSync(dir)) return files;
  for (const name of readdirSync(dir).sort())
    if (name.endsWith(".md")) files.set(`${LESSONS_DIR}/${name}`, readFileSync(join(dir, name), "utf8"));
  return files;
}

/**
 * Move the legacy file's lessons into the area files of a checkout and delete it. Idempotent: lessons already in an
 * area file are not added again. Returns what moved and what was dropped as a repeat.
 */
export function migrateLessons(root: string, rules: AreaRules): { moved: number; dropped: string[] } {
  const legacy = join(root, LEGACY);
  if (!existsSync(legacy)) return { moved: 0, dropped: [] };
  const files = lessonFiles(root);
  const before = new Map(files);
  const { moved, dropped } = foldLegacy(readFileSync(legacy, "utf8"), files, rules);
  mkdirSync(join(root, LESSONS_DIR), { recursive: true });
  for (const [file, content] of files)
    if (before.get(file) !== content) writeFileSync(join(root, file), content);
  rmSync(legacy);
  return { moved: moved.length, dropped };
}

/** What checking a migration found. */
export interface MigrationCheck {
  /** A lesson of the old file that no lesson file holds, or that more than one line holds. */
  problems: string[];
  /** Lessons of the old file dropped as a near-identical repeat of a line the lesson files hold, with that line. */
  dropped: Array<{ item: string; keptAs: string }>;
}

/**
 * Check a migration: every lesson of the old file is present exactly once in the lesson files, or was dropped as a
 * near-identical repeat (NEAR_IDENTICAL) of a line that is. No problems means every lesson is kept exactly once.
 */
export function checkMigration(old: string, files: Map<string, string>): MigrationCheck {
  const all = [...files.values()].flatMap((content) => lessonItems(content));
  const count = new Map<string, number>();
  for (const item of all) count.set(lessonKey(item), (count.get(lessonKey(item)) ?? 0) + 1);
  const result: MigrationCheck = { problems: [], dropped: [] };
  const seen = new Set<string>();
  for (const item of lessonItems(old)) {
    const key = lessonKey(item);
    if (seen.has(key)) continue;
    seen.add(key);
    const n = count.get(key) ?? 0;
    const keptAs = n === 0 ? nearIdentical(item, all) : undefined;
    if (keptAs !== undefined) result.dropped.push({ item, keptAs });
    else if (n !== 1) result.problems.push(`${n === 0 ? "missing" : `present ${n} times`}: ${item}`);
  }
  return result;
}

/** The area rules of a project from the defaults file. */
export function defaultRules(brain: string, project: string): AreaRules {
  const raw: unknown = YAML.parse(readFileSync(join(brain, "defaults.d", "lessons.yaml"), "utf8"));
  return projectAreas(lessonsSection.parse(raw), project);
}

function main(argv: string[]): number {
  const root = join(import.meta.dirname, "../../../..");
  const [command, arg] = argv;
  if (command === "migrate") {
    const { moved, dropped } = migrateLessons(root, defaultRules(join(root, "brain"), arg ?? "boros"));
    console.log(`Moved ${moved} lessons into ${LESSONS_DIR}/.`);
    if (dropped.length > 0) console.log(`Dropped as repeats:\n${dropped.map((d) => `- ${d}`).join("\n")}`);
    return 0;
  }
  if (command === "check" && arg) {
    const { problems, dropped } = checkMigration(readFileSync(arg, "utf8"), lessonFiles(root));
    for (const p of problems) console.error(p);
    for (const d of dropped) console.log(`Dropped as a repeat: ${d.item}\n  kept as: ${d.keptAs}`);
    if (problems.length === 0) console.log(`Every lesson of ${arg} is present exactly once.`);
    return problems.length === 0 ? 0 : 1;
  }
  console.error("usage: split-lessons.mjs migrate [project] | check <old-lessons-file>");
  return 2;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
