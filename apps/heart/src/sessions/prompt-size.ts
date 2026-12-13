import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Db } from "../db/database";
import type { GrowthLimits, PromptGrowth } from "../detectors/prompt-growth";

/** What a part of a session's fixed prompt is. */
export type PromptPartKind = "boros" | "rules" | "skills" | "tools";

/** One part of a session's fixed prompt the heart controls, with its approximate tokens. */
export interface PromptPart {
  kind: PromptPartKind;
  part: string;
  tokens: number;
}

/** A role's fixed prefix over a period: its average size and the parts that weigh the most. */
export interface RolePrefix {
  role: string;
  sessions: number;
  /** Average approximate tokens of the parts the heart controls. */
  avgTokens: number;
  /** Average real input tokens of the sessions' first model call, over the sessions where it is known. */
  avgFirstCallTokens: number | null;
  /** The heaviest parts, by average tokens per session. */
  top: Array<{ kind: PromptPartKind; part: string; avgTokens: number }>;
}

/** What the store reads: the heart's database or the inspector's read-only view of it. */
type Reads = Pick<Db, "all" | "get">;

const SEPARATOR = "\n\n---\n\n";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** A baseline needs this many sessions of the role: fewer say nothing about its usual size. */
const MIN_BASELINE = 3;
const TOP_PARTS = 5;
const RAISED_KEY = "prompt-growth:raised";

/** Approximate tokens of a text: about four characters a token. */
export function approxTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

/**
 * The boros pieces of a session's instructions (Instructions joins them with a rule): each named after its heading, cut
 * at its first ':' or '(' and without card ids, so a card's or project's name makes no new part (`## Card APP-1: …` is
 * `Card`).
 */
export function instructionParts(instructions: string): PromptPart[] {
  return instructions
    .split(SEPARATOR)
    .filter((piece) => piece.trim() !== "")
    .map((piece, i) => ({ kind: "boros" as const, part: pieceName(piece, i), tokens: approxTokens(piece) }));
}

function pieceName(piece: string, i: number): string {
  const heading = /^\s*#{1,6}\s+(.+)/.exec(piece)?.[1];
  const name = heading
    ?.split(/[:(]/)[0]
    ?.replace(/\b[A-Z][A-Z0-9]*-\d+\b/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return name ? name.slice(0, 80) : `piece ${i + 1}`;
}

function readText(path: string): string | null {
  return existsSync(path) && statSync(path).isFile() ? readFileSync(path, "utf8") : null;
}

function listDir(dir: string): string[] {
  return existsSync(dir) && statSync(dir).isDirectory() ? readdirSync(dir).sort() : [];
}

/** Markdown files under a folder, recursively, as paths relative to it. */
function markdownUnder(dir: string, prefix = ""): string[] {
  const out: string[] = [];
  for (const name of listDir(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...markdownUnder(path, `${prefix}${name}/`));
    else if (name.endsWith(".md")) out.push(`${prefix}${name}`);
  }
  return out;
}

/** A rule file scoped by `paths:` loads only for those files: it is not part of the fixed prompt. */
function pathScoped(text: string): boolean {
  const front = /^---\n([\s\S]*?)\n---/.exec(text)?.[1];
  return front !== undefined && /^paths\s*:/m.test(front);
}

/**
 * The project's rule files the runtime loads in every session of `cwd`: CLAUDE.md, AGENTS.md and the rules under
 * .claude/rules without a `paths:` scope.
 */
export function ruleParts(cwd: string): PromptPart[] {
  const parts: PromptPart[] = [];
  for (const file of ["CLAUDE.md", "AGENTS.md"]) {
    const text = readText(join(cwd, file));
    if (text) parts.push({ kind: "rules", part: file, tokens: approxTokens(text) });
  }
  const rules = join(cwd, ".claude", "rules");
  for (const rel of markdownUnder(rules)) {
    const text = readText(join(rules, rel));
    if (text && !pathScoped(text))
      parts.push({ kind: "rules", part: `.claude/rules/${rel}`, tokens: approxTokens(text) });
  }
  return parts;
}

/** The listing of the skills under a folder: what the runtime shows of each, its SKILL.md front matter. */
function skillListing(dir: string): number {
  let tokens = 0;
  for (const name of listDir(dir)) {
    const text = readText(join(dir, name, "SKILL.md"));
    if (!text) continue;
    const front = /^---\n([\s\S]*?)\n---/.exec(text)?.[1] ?? name;
    tokens += approxTokens(front);
  }
  return tokens;
}

/** The skills listed in every session: the project's own (.claude/skills) and boros's plugin folders. */
export function skillParts(cwd: string, pluginDirs: string[]): PromptPart[] {
  const parts: PromptPart[] = [];
  const project = skillListing(join(cwd, ".claude", "skills"));
  if (project > 0) parts.push({ kind: "skills", part: "project skills listing", tokens: project });
  const plugin = pluginDirs.reduce((n, d) => n + skillListing(d), 0);
  if (plugin > 0) parts.push({ kind: "skills", part: "boros plugin skills listing", tokens: plugin });
  return parts;
}

/** The inspector (and action) tools' definitions a session is given: name, description and input schema. */
export function toolParts(
  tools: ReadonlyArray<{ name: string; description: string; input: unknown }>,
): PromptPart[] {
  if (tools.length === 0) return [];
  const tokens = tools.reduce(
    (n, t) => n + approxTokens(`${t.name}\n${t.description}\n${schemaText(t.input)}`),
    0,
  );
  return [{ kind: "tools", part: "inspector tool definitions", tokens }];
}

function schemaText(input: unknown): string {
  // A zod object's shape: its field names and their descriptions are what reach the model.
  const shape = (input as { shape?: Record<string, { description?: string }> } | null)?.shape;
  if (!shape) return "";
  return Object.entries(shape)
    .map(([k, v]) => `${k}: ${v?.description ?? ""}`)
    .join("\n");
}

/** Every part of one session's fixed prompt the heart controls. */
export function promptParts(spec: {
  instructions: string;
  cwd: string;
  skillDirs: string[];
  tools: ReadonlyArray<{ name: string; description: string; input: unknown }>;
}): PromptPart[] {
  return [
    ...instructionParts(spec.instructions),
    ...ruleParts(spec.cwd),
    ...skillParts(spec.cwd, spec.skillDirs),
    ...toolParts(spec.tools),
  ];
}

/**
 * The size of each session's fixed prompt (HEART-179), part by part, in tables that are never pruned: what each role's
 * fixed prefix weighs, what weighs most in it, and whether it grows.
 */
export class PromptSizes {
  constructor(
    private readonly db: Db,
    private readonly now: () => Date,
  ) {}

  /** Record a session's parts at its start; a session opened again (a restart, a fail-over) keeps its first record. */
  record(
    session: { id: string; project: string | null; kind: string; role: string },
    parts: PromptPart[],
  ): void {
    const merged = new Map<string, PromptPart>();
    for (const p of parts) {
      const key = `${p.kind}\u0000${p.part}`;
      const held = merged.get(key);
      merged.set(key, held ? { ...held, tokens: held.tokens + p.tokens } : p);
    }
    const total = parts.reduce((n, p) => n + p.tokens, 0);
    const existing = this.db.get<{ one: number }>(
      "SELECT 1 AS one FROM session_prompts WHERE session_id = ?",
      session.id,
    );
    if (existing) return;
    this.db.run(
      `INSERT INTO session_prompts (session_id, project, kind, role, at, approx_tokens)
       VALUES (?, ?, ?, ?, ?, ?)`,
      session.id,
      session.project,
      session.kind,
      session.role,
      this.now().toISOString(),
      total,
    );
    for (const p of merged.values())
      this.db.run(
        "INSERT OR IGNORE INTO session_prompt_parts (session_id, kind, part, approx_tokens) VALUES (?, ?, ?, ?)",
        session.id,
        p.kind,
        p.part,
        p.tokens,
      );
  }

  /** The session's first model call: its real input tokens, kept once. */
  firstCall(sessionId: string, inputTokens: number): void {
    this.db.run(
      "UPDATE session_prompts SET first_call_input_tokens = ? WHERE session_id = ? AND first_call_input_tokens IS NULL",
      inputTokens,
      sessionId,
    );
  }

  /** Each role's fixed prefix over the last `days` days, the largest first; one project's sessions, or every one. */
  byRole(days = 7, project: string | null = null): RolePrefix[] {
    return prefixByRole(this.db, new Date(this.now().getTime() - days * DAY), project);
  }

  /** Roles whose recent fixed prefix grew more than `limits.pct` over the days before. */
  growth(limits: GrowthLimits): PromptGrowth[] {
    const now = this.now().getTime();
    const recentSince = now - limits.recentHours * HOUR;
    const since = recentSince - limits.days * DAY;
    const rows = this.db.all<{ role: string; at: string; approx_tokens: number }>(
      "SELECT role, at, approx_tokens FROM session_prompts WHERE at >= ?",
      new Date(since).toISOString(),
    );
    const by = new Map<string, { recent: number[]; baseline: number[] }>();
    for (const r of rows) {
      const entry = by.get(r.role) ?? { recent: [], baseline: [] };
      by.set(r.role, entry);
      (Date.parse(r.at) >= recentSince ? entry.recent : entry.baseline).push(r.approx_tokens);
    }
    const out: PromptGrowth[] = [];
    for (const [role, { recent, baseline }] of by) {
      if (recent.length === 0 || baseline.length < MIN_BASELINE) continue;
      const recentTokens = mean(recent);
      const baselineTokens = mean(baseline);
      if (baselineTokens <= 0) continue;
      const pct = ((recentTokens - baselineTokens) / baselineTokens) * 100;
      if (pct > limits.pct)
        out.push({
          role,
          recentTokens: Math.round(recentTokens),
          baselineTokens: Math.round(baselineTokens),
          pct: Math.round(pct),
          recentSessions: recent.length,
          baselineSessions: baseline.length,
        });
    }
    return out.sort((a, b) => a.role.localeCompare(b.role));
  }

  /** The roles whose growth was already told, kept across restarts. */
  raised(): string[] {
    const raw = this.db.kvGet(RAISED_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((r): r is string => typeof r === "string") : [];
  }

  setRaised(roles: string[]): void {
    this.db.kvSet(RAISED_KEY, JSON.stringify([...roles].sort()));
  }
}

/** Each role's fixed prefix since `since` (shared by the store and the read-only inspector). */
export function prefixByRole(db: Reads, since: Date, project: string | null): RolePrefix[] {
  const at = since.toISOString();
  const roles = db.all<{ role: string; sessions: number; avg_tokens: number; avg_first: number | null }>(
    `SELECT role, COUNT(*) AS sessions, AVG(approx_tokens) AS avg_tokens, AVG(first_call_input_tokens) AS avg_first
     FROM session_prompts WHERE at >= ? AND (? IS NULL OR project = ?)
     GROUP BY role`,
    at,
    project,
    project,
  );
  const parts = db.all<{ role: string; kind: PromptPartKind; part: string; tokens: number }>(
    `SELECT s.role AS role, p.kind AS kind, p.part AS part, SUM(p.approx_tokens) AS tokens
     FROM session_prompts s JOIN session_prompt_parts p ON p.session_id = s.session_id
     WHERE s.at >= ? AND (? IS NULL OR s.project = ?)
     GROUP BY s.role, p.kind, p.part`,
    at,
    project,
    project,
  );
  return roles
    .map((r) => ({
      role: r.role,
      sessions: r.sessions,
      avgTokens: Math.round(r.avg_tokens),
      avgFirstCallTokens: r.avg_first === null ? null : Math.round(r.avg_first),
      top: parts
        .filter((p) => p.role === r.role)
        .map((p) => ({ kind: p.kind, part: p.part, avgTokens: Math.round(p.tokens / r.sessions) }))
        .sort((a, b) => b.avgTokens - a.avgTokens || a.part.localeCompare(b.part))
        .slice(0, TOP_PARTS),
    }))
    .sort((a, b) => b.avgTokens - a.avgTokens || a.role.localeCompare(b.role));
}

/** Each role's fixed prefix in words, one line per role, for the status file and the inspector. */
export function prefixLines(prefixes: RolePrefix[]): string[] {
  return prefixes.map((r) => {
    const first = r.avgFirstCallTokens === null ? "" : `, first call ${r.avgFirstCallTokens} input tokens`;
    const top = r.top.map((p) => `${p.part} (${p.kind}) ~${p.avgTokens}`).join(", ");
    return `- ${r.role}: ~${r.avgTokens} tokens over ${r.sessions} session(s)${first}; top: ${top || "none"}`;
  });
}

function mean(values: number[]): number {
  return values.reduce((n, v) => n + v, 0) / values.length;
}
