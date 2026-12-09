import type { Card } from "@boros/shared";
import picomatch from "picomatch";
import { type Scope, scopesOverlap, staticPrefix } from "./scope";

/**
 * Optimistic concurrency (FIX-87). Two cards whose write scopes overlap may still run at once: most overlaps never
 * conflict, and those that do are resolved when the second card merges (the conflict remedy). Only overlaps that a
 * merge cannot resolve safely lock: migrations, exclusive paths, a symbol both cards' plans name, and refactors that
 * move or split files.
 */

/** Files a merge always resolves by itself (lockfiles are regenerated, changelogs keep both sides): never a lock. */
export const NEVER_LOCK_PATHS = [
  "**/pnpm-lock.yaml",
  "**/package-lock.json",
  "**/npm-shrinkwrap.json",
  "**/yarn.lock",
  "**/bun.lock",
  "**/bun.lockb",
  "**/Cargo.lock",
  "**/poetry.lock",
  "**/uv.lock",
  "**/Gemfile.lock",
  "**/composer.lock",
  "**/go.sum",
  "**/CHANGELOG.md",
  "**/changelog.d/**",
  "**/.changeset/**",
];

/** Paths two cards never write at once, whatever the settings say: database migrations are ordered by nature. */
export const ALWAYS_EXCLUSIVE_PATHS = ["**/migrations/**", "**/migrations.*"];

export interface ConcurrencyRules {
  /** Globs whose overlaps never block (the built-in lockfiles and changelogs, plus scheduler.mergeablePaths). */
  mergeable: string[];
  /** Globs two cards never write at once (migrations, plus scheduler.exclusivePaths). */
  exclusive: string[];
  /** How many cards may write the same file at once (1: any overlap waits, as before FIX-87). */
  shared: number;
  /**
   * The tracked files of each repository (by repo name) that match `exclusive`: a folder region holding one of them
   * locks. A repository missing here is unknown, and every folder region in it is taken to hold one.
   */
  exclusiveFiles?: ReadonlyMap<string, readonly string[]>;
}

/** The rules the settings give, with the built-in paths. `shared` is the limit in force (see ConflictFeedback). */
export function concurrencyRules(
  s: { mergeablePaths: string[]; exclusivePaths: string[] },
  shared: number,
  exclusiveFiles?: ReadonlyMap<string, readonly string[]>,
): ConcurrencyRules {
  return {
    mergeable: [...NEVER_LOCK_PATHS, ...s.mergeablePaths],
    exclusive: exclusiveGlobs(s),
    shared: Math.max(1, shared),
    ...(exclusiveFiles ? { exclusiveFiles } : {}),
  };
}

/** The globs two cards never write at once: migrations and scheduler.exclusivePaths. */
export function exclusiveGlobs(s: { exclusivePaths: string[] }): string[] {
  return [...ALWAYS_EXCLUSIVE_PATHS, ...s.exclusivePaths];
}

/** Of a repository's tracked files, those that match the exclusive globs. */
export function exclusiveFilesIn(files: readonly string[], globs: string[]): string[] {
  return files.filter((f) => globs.some((g) => matcher(g)(f)));
}

/** The rules before FIX-87: any overlap waits. */
export const STRICT_RULES: ConcurrencyRules = { mergeable: [], exclusive: [], shared: 1 };

const matchers = new Map<string, (path: string) => boolean>();
function matcher(glob: string): (path: string) => boolean {
  let m = matchers.get(glob);
  if (!m) {
    m = picomatch(glob, { dot: true });
    matchers.set(glob, m);
  }
  return m;
}

/**
 * Whether everything a scope may write lies inside one of `globs`. A file scope is tested as it is; a folder scope
 * (`dir/**`) by a path inside its folder. Imprecise only towards "no", which only costs parallelism for mergeable
 * paths; exclusive paths use touchesExclusive, which also looks inside folders.
 */
export function within(scope: Scope, globs: string[]): boolean {
  if (globs.length === 0) return false;
  const prefix = staticPrefix(scope.glob);
  const exact = prefix.join("/") === scope.glob.replace(/^\.\//, "").replace(/\/+$/, "");
  const probe = exact ? prefix.join("/") : [...prefix, "__boros_probe__"].join("/");
  if (probe === "") return false;
  return globs.some((g) => matcher(g)(probe));
}

/**
 * Whether a region may write an exclusive path: it lies inside an exclusive glob, or it is a folder (or pattern) that
 * holds a tracked file matching one. With the repository's files unknown, any folder region may.
 */
export function touchesExclusive(region: Scope, rules: ConcurrencyRules): boolean {
  if (rules.exclusive.length === 0) return false;
  if (within(region, rules.exclusive)) return true;
  const glob = region.glob.replace(/^\.\//, "").replace(/\/+$/, "");
  if (staticPrefix(glob).join("/") === glob) return false;
  const files = rules.exclusiveFiles?.get(region.repo);
  if (!files) return true;
  const inRegion = matcher(glob);
  return files.some((f) => inRegion(f));
}

/** What an overlap between two cards' scopes does to the second card. */
export type OverlapKind =
  | { kind: "none" }
  | { kind: "shared"; region: Scope }
  | { kind: "lock"; region: Scope; why: string };

/** A card that holds (running) or takes (picked in this batch) its write scope. */
export interface Holder {
  id: string;
  scopes: Scope[];
  /** The card itself, when known: its type and plan decide some locks. */
  card?: Card;
}

/** Identifiers that look like code (camelCase, snake_case, a.b, f()), named in backticks in a card's plan. */
export function symbolsOf(card: Card | undefined): Set<string> {
  if (!card) return new Set();
  const text = [card.description ?? "", ...card.acceptance].join("\n");
  const out = new Set<string>();
  for (const m of text.matchAll(/`([^`\s]+)`/g)) {
    const raw = (m[1] as string).replace(/\(\)$/, "");
    if (!/^[A-Za-z_$][\w$]*(\.[A-Za-z_$][\w$]*)*$/.test(raw)) continue;
    // A file name (`heart.ts`) or a setting path (`scheduler.maxAgents`) is no symbol a merge could break.
    if (/\.(ts|tsx|js|jsx|mjs|cjs|md|json|ya?ml|toml|css|html|sql|sh|py|rs|go)$/.test(raw)) continue;
    if (raw.includes(".")) continue;
    const codeLike = /[a-z][A-Z]/.test(raw) || raw.includes("_") || (m[1] as string).endsWith("()");
    if (codeLike) out.add(raw);
  }
  return out;
}

/** The narrower of two overlapping scopes: what both may write. */
export function region(a: Scope, b: Scope): Scope {
  return staticPrefix(a.glob).length >= staticPrefix(b.glob).length ? a : b;
}

/**
 * How scope `a` of card `ca` and scope `b` of card `cb` overlap: not at all (or only in mergeable files), shared (both
 * may run, up to rules.shared cards per file), or locked.
 */
export function overlapKind(
  a: Scope,
  b: Scope,
  ca: Holder,
  cb: Holder,
  rules: ConcurrencyRules,
  shared: Set<string> = sharedSymbols(ca.card, cb.card),
): OverlapKind {
  if (!scopesOverlap(a, b)) return { kind: "none" };
  const r = region(a, b);
  if (within(r, rules.mergeable)) return { kind: "none" };
  if (touchesExclusive(r, rules)) return { kind: "lock", region: r, why: "exclusive path" };
  const refactor = [ca, cb].find((h) => h.card?.type === "refactor");
  if (refactor)
    return { kind: "lock", region: r, why: `${refactor.id} is a refactor that may move or split files` };
  if (shared.size > 0)
    return {
      kind: "lock",
      region: r,
      why: `both plans name ${[...shared].map((s) => `\`${s}\``).join(", ")}`,
    };
  if (rules.shared <= 1) return { kind: "lock", region: r, why: "shared file" };
  return { kind: "shared", region: r };
}

function sharedSymbols(a: Card | undefined, b: Card | undefined): Set<string> {
  const x = symbolsOf(a);
  if (x.size === 0) return x;
  const y = symbolsOf(b);
  return new Set([...x].filter((s) => y.has(s)));
}

/** Why a card cannot start next to the holders, or null when it can. */
export function conflictWith(candidate: Holder, holders: Holder[], rules: ConcurrencyRules): Conflict | null {
  for (const h of holders) {
    if (h.id === candidate.id) continue;
    const symbols = sharedSymbols(candidate.card, h.card);
    for (const s of candidate.scopes)
      for (const t of h.scopes) {
        const k = overlapKind(s, t, candidate, h, rules, symbols);
        if (k.kind === "lock")
          return {
            regions: [k.region],
            until: h.id,
            reason:
              rules.shared <= 1 && k.why === "shared file"
                ? `its write scope overlaps ${h.id} (${k.region.glob})`
                : `it must not share ${k.region.glob} with ${h.id}: ${k.why}`,
          };
      }
  }
  // Shared files: at most rules.shared cards on each.
  for (const s of candidate.scopes)
    for (const h of holders) {
      if (h.id === candidate.id) continue;
      for (const t of h.scopes) {
        const k = overlapKind(s, t, candidate, h, rules, new Set());
        if (k.kind !== "shared") continue;
        const on = holders.filter(
          (x) =>
            x.id !== candidate.id &&
            x.scopes.some((y) => overlapKind(k.region, y, candidate, x, rules, new Set()).kind !== "none"),
        );
        if (on.length >= rules.shared)
          return {
            regions: [k.region],
            until: on.map((x) => x.id).join(" or "),
            reason: `${on.length} cards already write ${k.region.glob} (${on.map((x) => x.id).join(", ")}), the limit of scheduler.sharedFileConcurrency (${rules.shared})`,
          };
      }
    }
  return null;
}

export interface Conflict {
  /** What the card waits for: the files it would share beyond the rules. */
  regions: Scope[];
  /** The running card (or cards, "A-1 or B-1") whose end frees what the card waits for. */
  until: string;
  reason: string;
}
