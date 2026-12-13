/**
 * Where a project's lessons live (HEART-178, ADR 0085): one file per area under `.claude/rules/lessons/`, which
 * Claude Code loads only while an agent works on files under its `paths:` frontmatter, and a small always-loaded
 * `general.md` for lessons that match no area. Which area a lesson belongs to comes from the area rules in settings.
 */
import type { LessonAreaRule, LessonRules, Settings } from "@boros/shared";
import picomatch from "picomatch";
import { wordOverlap } from "./lesson-dedupe";

/** The folder of a project's lesson files. */
export const LESSONS_DIR = ".claude/rules/lessons";
/** The always-loaded file: lessons that belong to no area. */
export const GENERAL_LESSONS_FILE = `${LESSONS_DIR}/general.md`;

/** An area with its name. */
export interface LessonArea extends LessonAreaRule {
  name: string;
}

/** A lesson as one line: it becomes one item of a list. */
export const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();

/** What makes two lessons the same: their words, whatever the case, spacing, final period or card. */
export const lessonKey = (text: string): string =>
  oneLine(text)
    .replace(/ \([A-Z][A-Z0-9]*-\d+\)( \([A-Z][A-Z0-9]*-\d+\))*$/, "")
    .replace(/[.\s]+$/, "")
    .toLowerCase();

/** A project's lesson rules, ready to classify with: its areas in order and its general words. */
export interface AreaRules {
  general: string[];
  areas: LessonArea[];
}

/** The rules of a project: its own when settings name any, the defaults otherwise. */
export function projectAreas(settings: Settings["lessons"], project: string): AreaRules {
  const rules: LessonRules = settings.projects[project] ?? settings.defaults;
  return {
    general: rules.general ?? [],
    areas: Object.entries(rules.areas).map(([name, rule]) => ({
      name,
      paths: rule.paths,
      words: rule.words ?? [],
    })),
  };
}

/** The file of an area (null: the general file). */
export const areaFile = (area: string | null): string =>
  area === null ? GENERAL_LESSONS_FILE : `${LESSONS_DIR}/${area}.md`;

/** Whether a repository path is one of the lesson files the heart writes. */
export const isLessonFile = (path: string): boolean =>
  path.startsWith(`${LESSONS_DIR}/`) && path.endsWith(".md");

/** Tokens of a lesson that look like paths: they hold a slash, or are a file name with an extension. */
function pathTokens(text: string): string[] {
  return text
    .split(/[\s`'"(),;:]+/)
    .map((t) => t.replace(/^[^\w.*/-]+|[^\w*/]+$/g, ""))
    .filter((t) => t.includes("/") || /^[\w-]+(\.[\w-]+)+$/.test(t));
}

const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Whether `word` appears in `text` as a whole word (or name), whatever the case. */
const hasWord = (text: string, word: string): boolean =>
  new RegExp(`(?<![\\w.])${escapeRegExp(word)}(?![\\w])`, "i").test(text);

/** Whether a path a lesson names falls under a glob: the glob matches it, or the path is inside the glob's folder. */
function pathMatches(token: string, glob: string): boolean {
  if (picomatch(glob, { dot: true })(token)) return true;
  const base = picomatch.scan(glob).base;
  return base !== "" && (token === base || token.startsWith(`${base}/`));
}

/** How strongly a lesson belongs to an area: 2 for each path it names under the area's paths, 1 for each word. */
export function areaScore(text: string, area: LessonAreaRule): number {
  const paths = pathTokens(text).filter((t) => area.paths.some((g) => pathMatches(t, g))).length;
  const words = (area.words ?? []).filter((w) => hasWord(text, w)).length;
  return 2 * paths + words;
}

/**
 * The area a lesson belongs to (the first of the best scores), or null for the general file: a lesson that names a
 * general word, or matches no area, stays in the file every session loads.
 */
export function classifyLesson(text: string, rules: AreaRules): string | null {
  if (rules.general.some((w) => hasWord(text, w))) return null;
  let best: { name: string; score: number } | null = null;
  for (const area of rules.areas) {
    const score = areaScore(text, area);
    if (score > 0 && (best === null || score > best.score)) best = { name: area.name, score };
  }
  return best?.name ?? null;
}

/** The lessons of a file's content: its list items, without the dash. */
export const lessonItems = (content: string | null): string[] =>
  (content ?? "")
    .split("\n")
    .filter((l) => l.startsWith("- "))
    .map((l) => l.slice(2));

const GENERAL_HEADER = `# Lessons learned

Short rules learned while working on this project. Keep each one specific and actionable; remove it when it is no
longer true. This file holds the lessons for every session; lessons about one area are in the files beside it
(\`${LESSONS_DIR}/<area>.md\`), which load only while you work on files under their \`paths:\`. When your work concerns
an area without touching its paths, read its file yourself.
`;

/** A new area file: its `paths:` frontmatter and a title, without lessons yet. */
function areaHeader(area: LessonArea): string {
  return [
    "---",
    "paths:",
    ...area.paths.map((p) => `  - ${JSON.stringify(p)}`),
    "---",
    "",
    `# Lessons learned: ${area.name}`,
    "",
    "Short rules learned while working on this area of the project. Keep each one specific and actionable; remove it",
    "when it is no longer true.",
    "",
  ].join("\n");
}

/** Append list items to a lesson file's content (null: a new file with the header of its area). */
export function appendItems(content: string | null, area: LessonArea | null, items: string[]): string {
  const current = content ?? (area === null ? GENERAL_HEADER : areaHeader(area));
  if (items.length === 0) return current;
  const list = items.map((i) => `- ${i}`).join("\n");
  return `${current.trimEnd()}\n${current.includes("\n- ") ? "" : "\n"}${list}\n`;
}

/** A lesson line placed in a file: its text with the card it came from. */
export interface PlacedLesson {
  /** The list item without its dash, e.g. `Run the db first (APP-1)`. */
  item: string;
  /** The repository path of the file it goes to. */
  file: string;
}

/**
 * Write list items into the lesson files by area. `files` maps each lesson file's repository path to its content
 * (missing: no such file yet) and is updated in place; returns where each item went.
 */
export function placeItems(files: Map<string, string>, items: string[], rules: AreaRules): PlacedLesson[] {
  const placed: PlacedLesson[] = [];
  const byFile = new Map<string, { area: LessonArea | null; items: string[] }>();
  for (const item of items) {
    const name = classifyLesson(item, rules);
    const file = areaFile(name);
    const area = rules.areas.find((a) => a.name === name) ?? null;
    const entry = byFile.get(file) ?? { area, items: [] };
    entry.items.push(item);
    byFile.set(file, entry);
    placed.push({ item, file });
  }
  for (const [file, { area, items: list }] of byFile)
    files.set(file, appendItems(files.get(file) ?? null, area, list));
  return placed;
}

/**
 * Word overlap from which two lessons are the same lesson written twice (a word or two apart), not two rules: the
 * migration keeps only the first. Lower overlaps are left to each area's consolidation card.
 */
export const NEAR_IDENTICAL = 0.9;

/** The first of `items` that says the same as a lesson, a word or two apart. */
export const nearIdentical = (item: string, items: string[]): string | undefined =>
  items.find((other) => wordOverlap(item, other) >= NEAR_IDENTICAL);

/** What moving the single legacy file's lessons into the area files did. */
export interface FoldResult {
  /** Where each moved lesson went. */
  moved: PlacedLesson[];
  /**
   * Lessons left out because the same words, or nearly the same (NEAR_IDENTICAL), were already in a lesson file or
   * earlier in the legacy file.
   */
  dropped: string[];
}

/**
 * Move every lesson of the legacy single file (`.claude/rules/lessons.md`) into the area files by area, once each: a
 * lesson whose words (without its card) a lesson file already holds, or nearly holds, or that the legacy file holds
 * twice, is dropped. `files` is updated in place.
 */
export function foldLegacy(legacy: string, files: Map<string, string>, rules: AreaRules): FoldResult {
  const kept = [...files.values()].flatMap((c) => lessonItems(c));
  const known = new Set(kept.map(lessonKey));
  const items: string[] = [];
  const dropped: string[] = [];
  for (const item of lessonItems(legacy)) {
    const key = lessonKey(item);
    if (!key) continue;
    if (known.has(key) || nearIdentical(item, kept) !== undefined) {
      dropped.push(item);
      continue;
    }
    known.add(key);
    kept.push(item);
    items.push(item);
  }
  return { moved: placeItems(files, items, rules), dropped };
}

/**
 * The problems of a project's lesson files: a lesson whose words appear more than once across them. `files` maps each
 * lesson file's path to its content.
 */
export function repeatedLessons(files: Map<string, string>): string[] {
  const seen = new Map<string, string>();
  const problems: string[] = [];
  for (const [file, content] of files)
    for (const item of lessonItems(content)) {
      const key = lessonKey(item);
      const first = seen.get(key);
      if (first !== undefined) problems.push(`${file}: "${item}" repeats a lesson of ${first}`);
      else seen.set(key, file);
    }
  return problems;
}
