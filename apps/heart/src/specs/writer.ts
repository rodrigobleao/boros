import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix } from "node:path";
import { CreateSpecAction, type SpecPhase } from "@boros/shared";
import { type CardDraft, readSpec, type SpecError } from "./reader";

/** A file to write, by its path from the repository root. */
export interface SpecFile {
  path: string;
  content: string;
}

export type SpecWriting =
  | { ok: true; dir: string; files: SpecFile[]; drafts: CardDraft[] }
  | { ok: false; errors: SpecError[] };

/** Where a payload problem points: it is in the action, not in a file (line 0). */
const PAYLOAD = "create_spec";

/**
 * Renders a create_spec action into the files of `specs/<NNN>-<name>/`, NNN the next number after the repository's
 * spec folders (or `number`, when the caller knows a better one), and checks them with the reader that turns specs
 * into cards: when it finds a problem, its errors are returned and nothing is to be written. Nothing is written into
 * the repository here.
 */
export function writeSpec(
  repoDir: string,
  input: unknown,
  now: Date = new Date(),
  number?: string,
): SpecWriting {
  const parsed = CreateSpecAction.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      errors: parsed.error.issues.map((issue) => ({
        file: PAYLOAD,
        line: 0,
        message: issue.path.length > 0 ? `${issue.path.join(".")}: ${issue.message}` : issue.message,
      })),
    };
  }
  const spec = parsed.data;
  const dir = posix.join("specs", `${number ?? nextNumber(repoDir)}-${spec.name}`);
  const files = renderSpec(spec, dir, now.toISOString().slice(0, 10));
  const reading = readRendered(repoDir, dir, files);
  return reading.ok
    ? { ok: true, dir, files, drafts: reading.drafts }
    : { ok: false, errors: reading.errors };
}

/** The number after the highest of the repository's `specs/<NNN>-…` folders, three digits at least. */
export function nextNumber(repoDir: string): string {
  const specs = join(repoDir, "specs");
  const folders = existsSync(specs)
    ? readdirSync(specs, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
    : [];
  return numberAfter(folders);
}

/** The number after the highest of these spec folder names (`<NNN>-<name>`) and taken numbers, three digits at least. */
export function numberAfter(folders: string[], taken: number[] = []): string {
  const numbers = folders
    .map((name) => /^(\d+)-/.exec(name)?.[1])
    .filter((n): n is string => n !== undefined)
    .map(Number);
  return String(Math.max(0, ...numbers, ...taken) + 1).padStart(3, "0");
}

/**
 * Reads the rendered files with the spec reader from a copy of the repository: its top-level entries are linked,
 * so paths the tasks name resolve as they will once the spec is merged, and the repository is never touched.
 */
function readRendered(repoDir: string, dir: string, files: SpecFile[]): ReturnType<typeof readSpec> {
  const copy = mkdtempSync(join(tmpdir(), "boros-spec-"));
  try {
    if (existsSync(repoDir)) {
      for (const entry of readdirSync(repoDir)) {
        if (entry !== "specs") symlinkSync(join(repoDir, entry), join(copy, entry));
      }
    }
    for (const file of files) {
      const path = join(copy, file.path);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, file.content);
    }
    return readSpec(copy, dir);
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
}

function renderSpec(spec: CreateSpecAction, dir: string, date: string): SpecFile[] {
  const file = (name: string, content: string): SpecFile => ({ path: posix.join(dir, name), content });
  const branch = posix.basename(dir);
  return [
    file("spec.md", specMd(spec, branch, date)),
    file("plan.md", planMd(spec, branch, date)),
    file("tasks.md", tasksMd(spec, dir)),
    ...(spec.dataModel ? [file("data-model.md", `# Data Model: ${spec.title}\n\n${spec.dataModel}\n`)] : []),
    ...(spec.research ? [file("research.md", `# Research: ${spec.title}\n\n${spec.research}\n`)] : []),
    ...spec.contracts.map((c) => file(posix.join("contracts", c.path), `${c.content}\n`)),
  ];
}

const priorityOf = (spec: CreateSpecAction, story: number): number =>
  spec.stories[story - 1]?.priority ?? story;

function specMd(spec: CreateSpecAction, branch: string, date: string): string {
  const out = [
    `# Feature Specification: ${spec.title}`,
    `**Feature Branch**: \`${branch}\``,
    `**Created**: ${date}`,
    "**Status**: Draft",
    `**Input**: User description: "${spec.input}"`,
    "## User Scenarios & Testing *(mandatory)*",
  ];
  spec.stories.forEach((story, i) => {
    const n = i + 1;
    out.push(`### User Story ${n} - ${story.title} (Priority: P${priorityOf(spec, n)})`, story.description);
    if (story.why) out.push(`**Why this priority**: ${story.why}`);
    if (story.independentTest) out.push(`**Independent Test**: ${story.independentTest}`);
    out.push("**Acceptance Scenarios**:", story.scenarios.map((s, j) => `${j + 1}. ${s}`).join("\n"), "---");
  });
  if (spec.edgeCases.length > 0) out.push("### Edge Cases", bullets(spec.edgeCases));
  out.push(
    "## Requirements *(mandatory)*",
    "### Functional Requirements",
    spec.requirements.map((r, i) => `- **FR-${pad(i + 1)}**: ${r}`).join("\n"),
  );
  if (spec.successCriteria.length > 0)
    out.push(
      "## Success Criteria *(mandatory)*",
      "### Measurable Outcomes",
      spec.successCriteria.map((c, i) => `- **SC-${pad(i + 1)}**: ${c}`).join("\n"),
    );
  return document(out);
}

function planMd(spec: CreateSpecAction, branch: string, date: string): string {
  const { plan } = spec;
  const out = [
    `# Implementation Plan: ${spec.title}`,
    `**Branch**: \`${branch}\` | **Date**: ${date} | **Spec**: [spec.md](spec.md)`,
    "## Summary",
    plan.summary,
  ];
  if (plan.technicalContext) out.push("## Technical Context", plan.technicalContext);
  // The two optional sections the spec reader takes skills and references from (specs/plan.ts).
  if (plan.skills.length > 0) out.push("## Skills", bullets(plan.skills));
  if (plan.references.length > 0)
    out.push(
      "## Reference Implementations",
      bullets(plan.references.map((r) => `${r.github}@${r.sha}: ${r.paths.join(", ")}`)),
    );
  if (plan.structure) out.push("## Project Structure", "```text", plan.structure, "```");
  return document(out);
}

function tasksMd(spec: CreateSpecAction, dir: string): string {
  const out = [
    "---",
    `description: ${JSON.stringify(`Task list for ${spec.title}`)}`,
    "---",
    "",
    `# Tasks: ${spec.title}`,
    "",
    `**Input**: Design documents from \`/${dir}/\``,
    "",
    "## Format: `[ID] [P?] [Story] Description`",
    "",
    "- **[P]**: Can run in parallel (different files, no dependencies)",
    "- **[Story]**: Which user story this task belongs to (e.g., US1, US2, US3)",
  ];
  let id = 0;
  spec.phases.forEach((phase, i) => {
    out.push("", `## Phase ${i + 1}: ${phaseTitle(spec, phase)}`, "");
    if (phase.purpose) out.push(`**Purpose**: ${phase.purpose}`, "");
    for (const task of phase.tasks) {
      id += 1;
      const markers = [task.parallel ? "[P]" : "", phase.story ? `[US${phase.story}]` : ""].filter(Boolean);
      out.push(`- [ ] ${[`T${pad(id)}`, ...markers, task.description].join(" ")}`);
    }
    out.push("", "---");
  });
  return `${out.join("\n")}\n`;
}

function phaseTitle(spec: CreateSpecAction, phase: SpecPhase): string {
  switch (phase.kind) {
    case "setup":
      return "Setup (Shared Infrastructure)";
    case "foundational":
      return "Foundational (Blocking Prerequisites)";
    case "polish":
      return "Polish & Cross-Cutting Concerns";
    case "story": {
      const n = phase.story ?? 0;
      // An unknown story keeps its number, so the reader names it.
      const title = spec.stories[n - 1]?.title ?? "";
      return `User Story ${n}${title ? ` - ${title}` : ""} (Priority: P${priorityOf(spec, n)})`;
    }
  }
}

const pad = (n: number): string => String(n).padStart(3, "0");
const bullets = (items: string[]): string => items.map((item) => `- ${item}`).join("\n");
const document = (blocks: string[]): string => `${blocks.join("\n\n")}\n`;
