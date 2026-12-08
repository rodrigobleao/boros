import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, posix } from "node:path";
import type { Reference } from "@boros/shared";
import { scopesOverlap } from "../scheduler/scope";
import { contentLines, type Line, type Report, type SpecError } from "./markdown";
import { namedPaths } from "./paths";
import { type Plan, parsePlan } from "./plan";
import { parseStories, type Story } from "./spec";
import { type Phase, parsePhases } from "./tasks";

export type { SpecError } from "./markdown";

/** What one phase of a spec's tasks.md says about its card (ADR 0036). */
export interface CardDraft {
  /** "setup", "foundational", "US<n>" or "polish": the draft's name inside its spec. */
  phase: string;
  title: string;
  writeScope: string[];
  /** The `phase` of the drafts of this spec that must be done first. */
  dependsOn: string[];
  /** The story's scenarios; empty for the phases without a user story (ADR 0036 leaves theirs open). */
  acceptance: string[];
  /** Paths from the repository root of the files under the spec's contracts/ folder. */
  contracts: string[];
  skills: string[];
  references: Reference[];
}

export type SpecReading = { ok: true; drafts: CardDraft[] } | { ok: false; errors: SpecError[] };

/**
 * Reads a spec folder in the Spec Kit format (github/spec-kit at be0c8d65066b) into one card draft per phase.
 * `specDir` is relative to the repository, e.g. "specs/001-photo-albums". Every problem found is returned.
 */
export function readSpec(repoDir: string, specDir: string): SpecReading {
  const errors: SpecError[] = [];
  try {
    const drafts = readDrafts(repoDir, specDir, errors);
    return errors.length > 0 ? { ok: false, errors } : { ok: true, drafts };
  } catch (error) {
    const message = `cannot read the spec folder: ${error instanceof Error ? error.message : String(error)}`;
    return { ok: false, errors: [...errors, { file: specDir, line: 1, message }] };
  }
}

function readDrafts(repoDir: string, specDir: string, errors: SpecError[]): CardDraft[] {
  const reporter =
    (name: string): Report =>
    (line, message) => {
      errors.push({ file: posix.join(specDir, name), line, message });
    };

  const read = <T>(name: string, parse: (lines: Line[], report: Report) => T): T | undefined => {
    const report = reporter(name);
    const path = join(repoDir, specDir, name);
    if (!existsSync(path)) {
      report(1, `${name} is missing`);
      return undefined;
    }
    let markdown: string;
    try {
      markdown = readFileSync(path, "utf8");
    } catch (error) {
      report(1, `cannot read ${name}: ${error instanceof Error ? error.message : String(error)}`);
      return undefined;
    }
    return parse(contentLines(markdown, report), report);
  };

  const stories = read("spec.md", parseStories);
  const plan = read("plan.md", parsePlan);
  const phases = read("tasks.md", parsePhases);
  if (!phases) return [];
  if (phases.length === 0) reporter("tasks.md")(1, 'tasks.md has no "## Phase <n>: …" heading');

  if (stories) checkStories(phases, stories, reporter("spec.md"), reporter("tasks.md"));
  const scopes = new Map(
    phases.map((p) => [p, writeScope(p, repoDir, specDir, reporter("tasks.md"))] as const),
  );
  return toDrafts(scopes, stories ?? new Map(), plan, contractsOf(repoDir, specDir));
}

function checkStories(phases: Phase[], stories: Map<number, Story>, inSpec: Report, inTasks: Report): void {
  for (const phase of phases) {
    for (const task of phase.tasks) {
      if (task.story !== undefined && !stories.has(task.story))
        inTasks(task.line, `task ${task.id} has an unknown story marker [US${task.story}]: not in spec.md`);
    }
    if (phase.story === undefined) continue;
    const story = stories.get(phase.story);
    if (!story) inTasks(phase.line, `User Story ${phase.story} is not in spec.md`);
    else if (story.scenarios.length === 0)
      inSpec(story.line, `User Story ${story.number} has no Given/When/Then acceptance scenarios`);
  }
}

function writeScope(phase: Phase, repoDir: string, specDir: string, report: Report): string[] {
  const scope = new Set<string>();
  for (const task of phase.tasks) {
    for (const path of namedPaths(task.description)) {
      if (path.split("/").includes("..")) {
        report(task.line, `task ${task.id} names a path outside the repository: ${path}`);
        continue;
      }
      // "contracts/x.yaml" cites the spec's own file unless the repository has one there too.
      if (existsSync(join(repoDir, specDir, path)) && !existsSync(join(repoDir, path))) continue;
      scope.add(toGlob(repoDir, path));
    }
  }
  if (scope.size === 0) report(phase.line, `phase "${phase.title}" names no file path in its tasks`);
  return [...scope];
}

/** Write scopes are globs: a directory covers its files, and brackets in a file name are literal. */
function toGlob(repoDir: string, path: string): string {
  const literal = path.replace(/[[\]()]/g, "\\$&");
  if (path.includes("*")) return literal;
  const directory =
    path.endsWith("/") || statSync(join(repoDir, path), { throwIfNoEntry: false })?.isDirectory();
  return directory ? posix.join(literal, "**") : literal;
}

function contractsOf(repoDir: string, specDir: string): string[] {
  const folder = posix.join(specDir, "contracts");
  if (!existsSync(join(repoDir, folder))) return [];
  return readdirSync(join(repoDir, folder), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && !entry.name.startsWith("."))
    .map((entry) => posix.relative(posix.resolve(repoDir), posix.join(entry.parentPath, entry.name)))
    .sort();
}

function phaseName(phase: Phase): string {
  return phase.kind === "story" ? `US${phase.story}` : phase.kind;
}

function toDrafts(
  scopes: Map<Phase, string[]>,
  stories: Map<number, Story>,
  plan: Plan | undefined,
  contracts: string[],
): CardDraft[] {
  const phases = [...scopes.keys()];
  const setup = phases.filter((p) => p.kind === "setup").map(phaseName);
  const foundational = phases.filter((p) => p.kind === "foundational").map(phaseName);
  const storyPhases = phases.filter((p) => p.kind === "story");
  // A spec without one of the early phases still keeps the order of those it has.
  const base = foundational.length > 0 ? foundational : setup;

  const rank = (p: Phase): [number, number] => [stories.get(p.story ?? 0)?.priority ?? 0, p.story ?? 0];
  const goesBefore = (a: Phase, b: Phase): boolean => {
    const [pa, na] = rank(a);
    const [pb, nb] = rank(b);
    return pa < pb || (pa === pb && na < nb);
  };
  const shareFiles = (a: Phase, b: Phase): boolean =>
    (scopes.get(a) ?? []).some((x) =>
      (scopes.get(b) ?? []).some((y) => scopesOverlap({ repo: "", glob: x }, { repo: "", glob: y })),
    );

  const dependsOn = (phase: Phase): string[] => {
    if (phase.kind === "setup") return [];
    if (phase.kind === "foundational") return setup;
    if (phase.kind === "polish") return storyPhases.length > 0 ? storyPhases.map(phaseName) : base;
    const earlier = storyPhases.filter((o) => goesBefore(o, phase) && shareFiles(o, phase));
    return [...base, ...earlier.map(phaseName)];
  };

  return phases.map((phase) => ({
    phase: phaseName(phase),
    title: phase.title,
    writeScope: scopes.get(phase) ?? [],
    dependsOn: dependsOn(phase),
    acceptance: stories.get(phase.story ?? 0)?.scenarios ?? [],
    contracts,
    skills: plan?.skills ?? [],
    references: plan?.references ?? [],
  }));
}
