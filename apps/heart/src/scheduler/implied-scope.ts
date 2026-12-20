import { fileSafeCardRef, type ImpliedScopeRule } from "@boros/shared";
import picomatch from "picomatch";
import { parseScope } from "./scope";

/**
 * Implied write scope (FIX-229): files every card of a kind needs, whatever its planner listed. A card that touches
 * brain/ writes its changelog fragment, a new migration lists itself in the registry, an ADR takes the next free
 * number at merge, a source file has a sibling test, a new heart or runner module is wired in heart.ts or runner.ts.
 * The rules are settings (`scheduler.impliedScope`); create_cards, promote_card and the replan add what they imply to
 * a card's write scope, and implied entries never count toward scheduler.scopeCap.
 */

/** Characters that make a scope entry a pattern rather than one file. */
const WILDCARD = /[*?[\]{}!]/;

/** A card id placeholder the head writes before the heart assigns the id (`WEB-?1`). */
const PLACEHOLDERS = /\b[A-Z][A-Z0-9]*-\?[A-Za-z0-9]+/g;

/** What the rules need to know about the card's repository. */
export interface ImpliedContext {
  /** The card's id: `{card}` in a rule's files. */
  card: string;
  /** The card's repository: entries without a `repo:` prefix belong to it. */
  repo: string;
  /**
   * The tracked files of a repository (by name), or null when unknown. A rule with `onlyNew` applies to a file entry
   * the repository lacks; with the files unknown, every file entry counts as new.
   */
  files?: (repo: string) => readonly string[] | null;
}

const matchers = new Map<string, (path: string) => boolean>();
function matcher(glob: string): (path: string) => boolean {
  let m = matchers.get(glob);
  if (!m) {
    m = picomatch(glob, { dot: true });
    matchers.set(glob, m);
  }
  return m;
}

/** The parts of an entry a rule's file template may use. */
function partsOf(glob: string): { dir: string; base: string; ext: string; unnumbered: string } {
  const clean = glob.replace(/^\.\//, "");
  const slash = clean.lastIndexOf("/");
  const dir = slash >= 0 ? clean.slice(0, slash) : "";
  const name = clean.slice(slash + 1);
  const dot = name.lastIndexOf(".");
  const base = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot + 1) : "";
  return { dir, base, ext, unnumbered: base.replace(/^(?:\d+|\*)-/, "") };
}

/** A rule's file template filled for one entry, or null when it cannot name a path (a pattern folder). */
function fill(template: string, card: string, glob: string): string | null {
  const parts = partsOf(glob);
  if (template.includes("{dir}") && WILDCARD.test(parts.dir)) return null;
  const out = template
    .replaceAll("{card}", card)
    .replaceAll("{dir}", parts.dir)
    .replaceAll("{base}", parts.base)
    .replaceAll("{ext}", parts.ext)
    .replaceAll("{unnumbered}", parts.unnumbered)
    .replace(/\/{2,}/g, "/")
    .replace(/^\//, "");
  return out === "" ? null : out;
}

/** Whether a rule applies to one entry of the scope. */
function applies(rule: ImpliedScopeRule, glob: string, repo: string, ctx: ImpliedContext): boolean {
  const clean = glob.replace(/^\.\//, "");
  if (!matcher(rule.when)(clean)) return false;
  if (rule.except.some((e) => matcher(e)(clean))) return false;
  if (!rule.onlyNew || WILDCARD.test(clean)) return true;
  // A file entry is a new module when its repository does not have it yet.
  const files = ctx.files?.(repo);
  return !files?.includes(clean);
}

/** Whether an entry of the scope already covers `glob` of `repo` (the same entry, or a pattern matching it). */
function covered(scope: ReadonlyArray<{ repo: string; glob: string }>, repo: string, glob: string): boolean {
  return scope.some(
    (s) => s.repo === repo && (s.glob === glob || matcher(s.glob.replace(/^\.\//, ""))(glob)),
  );
}

/**
 * The entries `rules` imply for a write scope, in the order their sources appear, without those the scope already
 * covers. An entry with a `repo:` prefix implies entries with the same prefix. Implied entries imply nothing more.
 */
export function impliedEntries(
  writeScope: readonly string[],
  rules: readonly ImpliedScopeRule[],
  ctx: ImpliedContext,
): string[] {
  const scope = writeScope.map((entry) => parseScope(entry, ctx.repo));
  const out: string[] = [];
  const taken: Array<{ repo: string; glob: string }> = [...scope];
  for (const [i, entry] of writeScope.entries()) {
    const { repo, glob } = scope[i] ?? parseScope(entry, ctx.repo);
    const prefix = entry.indexOf(":") > 0 ? `${repo}:` : "";
    for (const rule of rules) {
      if (!applies(rule, glob, repo, ctx)) continue;
      for (const template of rule.add) {
        const path = fill(template, ctx.card, glob);
        if (path === null || covered(taken, repo, path)) continue;
        taken.push({ repo, glob: path });
        out.push(`${prefix}${path}`);
      }
    }
  }
  return out;
}

/** The rules settings give (scheduler.impliedScope, keyed by name), in their order. */
export function impliedRules(s: { impliedScope: Record<string, ImpliedScopeRule> }): ImpliedScopeRule[] {
  return Object.values(s.impliedScope);
}

/** A write scope with the entries its rules imply appended (each once). */
export function withImpliedScope(
  writeScope: readonly string[],
  rules: readonly ImpliedScopeRule[],
  ctx: ImpliedContext,
): string[] {
  return [...writeScope, ...impliedEntries(writeScope, rules, ctx)];
}

/**
 * The entries of a write scope its planner chose: those no other entry implies. They are what scheduler.scopeCap
 * counts; an implied entry costs nothing, even when the planner listed it.
 */
export function explicitEntries(
  writeScope: readonly string[],
  rules: readonly ImpliedScopeRule[],
  ctx: ImpliedContext,
): string[] {
  if (rules.length === 0) return [...writeScope];
  const unique = [...new Set(writeScope)];
  const implied = new Set<string>();
  for (const entry of unique) {
    const others = unique.filter((e) => e !== entry);
    // What the other entries imply, without counting the entry as already covering it.
    for (const e of impliedEntries(others, rules, ctx)) implied.add(e);
  }
  return unique.filter((e) => !implied.has(e));
}

/**
 * The changelog fragment a card always may write, named after its own id with the id's '#' written as '-'
 * (`brain/changelog.d/boros-1452.md`; AGENTS.md: a brain change adds one). It is in every card's write scope whether
 * or not the scope lists it (boros#1452): cards stopped out_of_scope only for writing it. Another card's fragment is
 * not.
 */
export function ownChangelogFragment(cardId: string): string {
  return `brain/changelog.d/${fileSafeCardRef(cardId)}.md`;
}

/** A write scope with the id placeholders the heart assigned replaced (`brain/changelog.d/WEB-?1.md`). */
export function resolveScopeIds(writeScope: readonly string[], ids: ReadonlyMap<string, string>): string[] {
  return writeScope.map((entry) => entry.replace(PLACEHOLDERS, (p) => ids.get(p) ?? p));
}
