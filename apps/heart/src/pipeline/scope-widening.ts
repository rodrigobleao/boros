import type { Risk, Settings } from "@boros/shared";
import picomatch from "picomatch";
import { FROZEN_ADR } from "../docscope/adr";
import { needsApproval } from "../scheduler/risk";
import { parseScope, type Scope, scopesOverlap } from "../scheduler/scope";

/** A running card whose write scope a widening may overlap. */
export interface RunningScope {
  card: string;
  scopes: Scope[];
}

/** One path a fang asked to add to its write scope, and why the heart may not grant it by itself. */
export interface WideningPath {
  /** As it would be written in the card's write scope (repository-relative). */
  path: string;
  /** Why the path can never be in this card's write scope (outside the repository, a settings file…). */
  outside: string | null;
  /** The protected pattern the path matches, or why it counts as protected. */
  protectedBy: string | null;
  /** Running cards whose write scope overlaps the path. */
  overlaps: string[];
}

export interface WideningContext {
  /** The card's repository. */
  repo: string;
  /** Protected patterns: the defaults plus the project's own. */
  protectedPatterns: string[];
  /** The other cards running now in the same project, with their current (possibly widened) scopes. */
  running: RunningScope[];
  /** Asked paths that are accepted decision records on the default branch: never granted (BRAIN-6). */
  frozen?: ReadonlySet<string>;
}

const GLOB = /[*?[\]{}!]/;

/** Why a path with wildcards counts as protected: what it covers cannot be told from the pattern alone. */
export const WILDCARD = "a pattern with wildcards";

/** The protected patterns that apply to a project: the defaults plus the ones its settings add. */
export function protectedPatterns(settings: Pick<Settings, "scope">, project: string): string[] {
  return [...new Set([...settings.scope.protected, ...(settings.scope.projects[project] ?? [])])];
}

/** Why a path can never be in a write scope of this repository, or null when it can. */
function outsideWhy(path: string, repo: string): string | null {
  const parts = path.split("/");
  if (path.length === 0 || path.length > 300) return "not a usable path";
  if (/[\\\p{Cc}]/u.test(path)) return "not a usable path";
  if (path.startsWith("/") || path.startsWith("~")) return "an absolute path, outside the repository";
  if (parts.some((s) => s === ".." || s === "")) return "it leaves the repository";
  if (parts.some((s) => s.toLowerCase() === ".git")) return "git's own files";
  if (/(^|\/)\.claude\/settings[^/]*\.json$/i.test(path))
    return "a settings file is never written by an agent";
  const scope = parseScope(path, repo);
  if (scope.repo !== repo) return `in another repository (${scope.repo})`;
  return null;
}

/**
 * Sort a fang's widening request: each path with what keeps the heart from granting it directly. A path with
 * wildcards counts as protected: whether it covers a protected file cannot be told from the pattern alone.
 */
export function classifyWidening(asked: unknown[] | undefined, ctx: WideningContext): WideningPath[] {
  const matchers = ctx.protectedPatterns.map((p) => ({ p, match: picomatch(p, { dot: true }) }));
  const seen = new Set<string>();
  const out: WideningPath[] = [];
  for (const raw of asked ?? []) {
    if (typeof raw !== "string") continue;
    let path = raw.trim().replace(/^\.\//, "");
    if (path.startsWith(`${ctx.repo}:`)) path = path.slice(ctx.repo.length + 1);
    if (path === "" || seen.has(path)) continue;
    seen.add(path);
    const outside = outsideWhy(path, ctx.repo) ?? (ctx.frozen?.has(path) ? FROZEN_ADR : null);
    if (outside) {
      out.push({ path, outside, protectedBy: null, overlaps: [] });
      continue;
    }
    const protectedBy = GLOB.test(path) ? WILDCARD : (matchers.find((m) => m.match(path))?.p ?? null);
    const scope = parseScope(path, ctx.repo);
    const overlaps = ctx.running
      .filter((r) => r.scopes.some((s) => scopesOverlap(s, scope)))
      .map((r) => r.card);
    out.push({ path, outside: null, protectedBy, overlaps });
  }
  return out;
}

/** True when the heart grants the path at once: inside the repository, unprotected, no running card's scope. */
export function isFree(p: WideningPath): boolean {
  return p.outside === null && p.protectedBy === null && p.overlaps.length === 0;
}

/**
 * Whether the heart grants protected paths by itself (FIX-208). A protected path makes the card high risk, so the
 * heart grants it when high risk needs no approval under `quality.approvalRisks`; otherwise the judge or the user
 * decides, as before.
 */
export function grantsProtected(approvalRisks: Risk[]): boolean {
  return !needsApproval("high", approvalRisks);
}

/**
 * True when the heart grants the path without asking: a free path, or, when `protectedOk` (see grantsProtected), a
 * protected one. A pattern with wildcards, a path outside the repository (settings files and accepted ADRs
 * included) or a running card's scope are never granted by the heart.
 */
export function heartGrants(p: WideningPath, protectedOk: boolean): boolean {
  if (p.outside !== null || p.overlaps.length > 0) return false;
  return p.protectedBy === null || (protectedOk && p.protectedBy !== WILDCARD);
}

/**
 * The lines the card's issue gets when the heart grants protected paths: which ones, and why the heart may.
 * Empty when none of the paths is protected.
 */
export function protectedGrantNote(paths: WideningPath[]): string[] {
  const kept = paths.filter((p) => p.protectedBy !== null);
  if (kept.length === 0) return [];
  return [
    "",
    `**Protected:** ${kept.map((p) => `${p.path} (${p.protectedBy})`).join(", ")}. The heart granted it because the settings require no approval for high risk (\`quality.approvalRisks\`); the card is now high risk.`,
  ];
}

/** What keeps the heart from granting a path by itself, for the judge and the card's issue. */
export function wideningReason(p: WideningPath): string {
  if (p.outside) return `${p.path}: ${p.outside}`;
  const why = [
    ...(p.protectedBy ? [`protected (${p.protectedBy})`] : []),
    ...(p.overlaps.length > 0 ? [`overlaps the write scope of running card ${p.overlaps.join(", ")}`] : []),
  ];
  return `${p.path}: ${why.join("; ") || "free"}`;
}
