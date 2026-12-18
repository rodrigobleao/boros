import type { Card, CardPhase, CardStatus } from "@boros/shared";
import picomatch from "picomatch";
import { isRegistry } from "../db/migration-numbering";
import { foldersOverlap, parseScope, type Scope, scopesOverlap, staticPrefix } from "./scope";

/**
 * Optimistic concurrency (FIX-87). Two cards whose write scopes overlap may still run at once: most overlaps never
 * conflict, and those that do are resolved when the second card merges (the conflict remedy). Only overlaps that a
 * merge cannot resolve safely lock: existing migrations, exclusive paths, a symbol both cards' plans name,
 * refactors, and a file a card moves, splits or deletes (HEART-169). Adding a migration never locks (FIX-108): new migrations are numbered when
 * their card merges, and their registry merges like a changelog.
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

/**
 * boros's own module registries (HEART-176, after ADR 0080): each new module adds one import line, so cards that add
 * different modules share the file and the later one resolves the one-line conflict at merge, like a changelog's.
 * Built in, like the lockfiles, so a settings file's own `scheduler.mergeablePaths` never drops them.
 */
export const BOROS_REGISTRY_PATHS = ["boros:apps/heart/src/heart/registry-modules.ts"];

/**
 * Paths two cards never write at once, whatever the settings say: database migrations are ordered by nature. Adding a
 * migration is the exception (see touchesExclusive): only existing ones lock.
 */
export const ALWAYS_EXCLUSIVE_PATHS = ["**/migrations/**", "**/migrations.*"];

export interface ConcurrencyRules {
  /**
   * Globs whose overlaps never block (the built-in lockfiles, changelogs and boros's module registries, plus
   * scheduler.mergeablePaths);
   * `<repo>:<glob>` applies to that repository only.
   */
  mergeable: string[];
  /** Globs two cards never write at once (migrations, plus scheduler.exclusivePaths). */
  exclusive: string[];
  /** How many cards may write the same file at once (1: any overlap waits, as before FIX-87). */
  shared: number;
  /**
   * How many cards may write the same Markdown file under `docs/` at once (scheduler.sharedDocsConcurrency,
   * boros#1426); absent: `shared`.
   */
  sharedDocs?: number;
  /**
   * The tracked files of each repository (by repo name) that match `exclusive`: a folder region holding one of them
   * locks. A repository missing here is unknown, and every folder region in it is taken to hold one.
   */
  exclusiveFiles?: ReadonlyMap<string, readonly string[]>;
}

/** The rules the settings give, with the built-in paths. `shared` is the limit in force (see ConflictFeedback). */
export function concurrencyRules(
  s: { mergeablePaths: string[]; exclusivePaths: string[]; sharedDocsConcurrency?: number },
  shared: number,
  exclusiveFiles?: ReadonlyMap<string, readonly string[]>,
): ConcurrencyRules {
  return {
    mergeable: [...NEVER_LOCK_PATHS, ...BOROS_REGISTRY_PATHS, ...s.mergeablePaths],
    exclusive: exclusiveGlobs(s),
    shared: Math.max(1, shared),
    ...(s.sharedDocsConcurrency !== undefined ? { sharedDocs: Math.max(1, s.sharedDocsConcurrency) } : {}),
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

/** The files scheduler.sharedDocsConcurrency limits instead of scheduler.sharedFileConcurrency (boros#1426). */
export const DOCS_PATHS = ["docs/**/*.md"];

/** A shared-file limit in force on a region: its number and the setting it comes from. */
export interface SharedLimit {
  limit: number;
  setting: "scheduler.sharedFileConcurrency" | "scheduler.sharedDocsConcurrency";
}

/**
 * Whether a region holds only Markdown files under `docs/`: a file (`docs/architecture.md`) or a pattern whose files
 * all are (`docs/adr/*-notes.md`, any `.md` pattern under `docs/`). A folder region (`docs/` and all below) may hold
 * other files: it is not.
 */
export function docsRegion(region: Scope): boolean {
  const glob = region.glob.replace(/^\.\//, "").replace(/\/+$/, "");
  if (within(region, DOCS_PATHS)) return true;
  const last = glob.split("/").pop() ?? "";
  return glob.startsWith("docs/") && /\.md$/.test(last) && !/[{}]/.test(last);
}

/**
 * How many cards may write a region at once: scheduler.sharedDocsConcurrency for Markdown files under `docs/`,
 * scheduler.sharedFileConcurrency for anything else (a folder region included, which may hold code).
 */
export function sharedLimit(region: Scope, rules: ConcurrencyRules): SharedLimit {
  if (rules.sharedDocs !== undefined && docsRegion(region))
    return { limit: rules.sharedDocs, setting: "scheduler.sharedDocsConcurrency" };
  return { limit: rules.shared, setting: "scheduler.sharedFileConcurrency" };
}

/** A running card's place in the runner's timeline: the phases open now, and what an open quota pause interrupted. */
export interface PhaseState {
  open: ReadonlySet<CardPhase>;
  /** The phase the open quota pause ended when it began (CardPhases.pause), when known. */
  quotaPaused?: CardPhase;
}

const WAIT_PHASES: ReadonlySet<CardPhase> = new Set<CardPhase>(["ci", "merge", "review"]);

/**
 * Whether a card's phase writes files (boros#1426): a card in CI, in the merge or waiting for its review only waits,
 * so it counts toward no shared-file limit. An open fang or fix turn writes; a quota pause writes unless it paused a
 * wait (a reviewer waiting for its quota); a card whose phase is unknown writes. Locks (exclusive paths,
 * restructured files, refactors) hold whatever the phase.
 */
export function writesInPhase(status: CardStatus | undefined, state: PhaseState): boolean {
  const { open } = state;
  if (open.has("fang") || open.has("fix")) return true;
  if (open.has("quota")) return state.quotaPaused === undefined || !WAIT_PHASES.has(state.quotaPaused);
  if (status === "review" || status === "awaiting_approval" || status === "merging") return false;
  return ![...open].some((p) => WAIT_PHASES.has(p));
}

/** A leased card as a holder in its phase: one that only waits is marked `writing: false` (boros#1426). */
export function holderInPhase(h: Holder, status: CardStatus | undefined, state: PhaseState): Holder {
  return writesInPhase(status, state) ? h : { ...h, writing: false };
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
  return globs.some((g) => {
    const glob = globIn(g, scope.repo);
    return glob !== null && matcher(glob)(probe);
  });
}

/**
 * The glob a rule entry applies in a repository: a plain glob applies in every repository, `<repo>:<glob>` (the
 * write-scope syntax) only in that one (HEART-175); null when it does not apply there.
 */
function globIn(entry: string, repo: string): string | null {
  const s = parseScope(entry, repo);
  return s.repo === repo ? s.glob : null;
}

/**
 * Whether a region may write an exclusive path: it lies inside an exclusive glob, or it is a folder (or pattern) that
 * holds a tracked file matching one. With the repository's files unknown, any folder region may.
 *
 * Migrations are the exception when the repository's files are known (FIX-108): a numbered migration
 * (`migrations/NNNN-what.ts`, or `migrations/*-what.ts`) that matches no tracked file only adds one, and a migration
 * registry only lists them; neither locks. A wider pattern inside the migrations, or any existing migration, still does.
 */
export function touchesExclusive(region: Scope, rules: ConcurrencyRules): boolean {
  if (rules.exclusive.length === 0) return false;
  const glob = region.glob.replace(/^\.\//, "").replace(/\/+$/, "");
  const exact = staticPrefix(glob).join("/") === glob;
  const files = rules.exclusiveFiles?.get(region.repo);
  if (within(region, rules.exclusive)) {
    if (!files || !onlyMigrations(region, rules)) return true;
    if (exact && isRegistry(glob, files)) return false;
    if (newMigrationName(glob) === null) return true;
    const inRegion = exact ? (f: string) => f === glob : matcher(glob);
    return files.some((f) => inRegion(f) && !isRegistry(f, files));
  }
  if (exact) return false;
  if (!files) return true;
  const inRegion = matcher(glob);
  return files.some((f) => inRegion(f) && !isRegistry(f, files));
}

/** Whether a region lies inside the built-in migration globs only, not in a scheduler.exclusivePaths glob. */
function onlyMigrations(region: Scope, rules: ConcurrencyRules): boolean {
  const extra = rules.exclusive.filter((g) => !ALWAYS_EXCLUSIVE_PATHS.includes(g));
  return within(region, ALWAYS_EXCLUSIVE_PATHS) && !within(region, extra);
}

/** Whether a glob names files of one folder: wildcards, if any, only in its last segment and never `**`. */
function oneFolder(glob: string): boolean {
  if (glob.includes("**")) return false;
  const segments = glob.split("/");
  return staticPrefix(glob).length >= segments.length - 1;
}

/**
 * The name a scope gives a numbered migration after its number (`migrations/0020-what.ts` or `migrations/*-what.ts`
 * → `what.ts`), or null when it names no single numbered migration (the layout boros renumbers at merge).
 */
function newMigrationName(glob: string): string | null {
  if (!oneFolder(glob)) return null;
  const segments = glob.split("/");
  const last = segments.pop() ?? "";
  if (segments.pop() !== "migrations") return null;
  const m = /^(?:\d{4,}|\*)-(.+)$/.exec(last);
  return m && !/[*?[\]{}!]/.test(m[1] as string) ? (m[1] as string) : null;
}

/**
 * Whether two overlapping scopes only add or list migrations (FIX-108): both lie in the migration globs, neither may
 * write an existing migration, and they are the registry or two new migrations of different names.
 */
function onlyNewMigrations(a: Scope, b: Scope, r: Scope, rules: ConcurrencyRules): boolean {
  const files = rules.exclusiveFiles?.get(r.repo);
  if (!files) return false;
  for (const s of [a, b]) if (!onlyMigrations(s, rules) || touchesExclusive(s, rules)) return false;
  const glob = r.glob.replace(/^\.\//, "");
  if (isRegistry(glob, files)) return true;
  const x = newMigrationName(a.glob);
  const y = newMigrationName(b.glob);
  return x !== null && y !== null && x !== y;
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
  /** Files its branch was seen to move or delete (git diff R or D, HEART-169), on top of those its text names. */
  restructures?: Scope[];
  /**
   * False while the card only waits (CI, merge, review; see writesInPhase): it then counts toward no shared-file
   * limit (boros#1426). Absent: it writes.
   */
  writing?: boolean;
}

/** A verb saying a card moves, splits or deletes a file (HEART-169). */
const RESTRUCTURE_VERB =
  /\b(?:mov(?:e|es|ed|ing)|split(?:s|ting)?|delet(?:e|es|ed|ing)|renam(?:e|es|ed|ing))\b/i;
/** A token that may name a file: plain path characters, its last segment with an extension. */
const FILE_TOKEN = /[A-Za-z0-9_@~./-]+/g;

const restructureCache = new WeakMap<Card, Scope[]>();

/**
 * The files of its write scope a card's text says it moves, splits or deletes (HEART-169): a sentence of its title,
 * description or criteria with such a verb names the file, by its path or by its bare name. Only files (a last segment
 * with an extension, no wildcard) count; a folder move is left to the refactor type.
 */
export function restructuresOf(card: Card | undefined): Scope[] {
  if (!card) return [];
  const known = restructureCache.get(card);
  if (known) return known;
  const scopes = card.writeScope.map((s) => parseScope(s, card.repo));
  const text = [card.title, card.description ?? "", ...card.acceptance].join("\n");
  const out = new Map<string, Scope>();
  for (const sentence of text.split(/\n|(?<=[.;!?:])\s+/)) {
    if (!RESTRUCTURE_VERB.test(sentence)) continue;
    for (const m of sentence.matchAll(FILE_TOKEN)) {
      const token = m[0].replace(/^\.\//, "").replace(/\.+$/, "");
      if (!/\.[A-Za-z0-9]+$/.test(token)) continue;
      for (const scope of scopes) {
        const named = token.includes("/")
          ? matcher(scope.glob)(token) || scope.glob === token
          : !WILDCARDS.test(scope.glob) && scope.glob.split("/").pop() === token;
        if (!named) continue;
        const glob = token.includes("/") ? token : scope.glob;
        out.set(`${scope.repo}:${glob}`, { repo: scope.repo, glob });
      }
    }
  }
  const found = [...out.values()];
  restructureCache.set(card, found);
  return found;
}

const WILDCARDS = /[*?[\]{}!]/;

/** What a holder moves, splits or deletes: what its text names and what its branch was seen to do. */
export function restructured(h: Holder): Scope[] {
  const named = restructuresOf(h.card);
  return h.restructures && h.restructures.length > 0 ? [...named, ...h.restructures] : named;
}

/** Why another card may not write a file a card moves, splits or deletes. */
export function restructureWhy(id: string, glob: string): string {
  return `${id} moves, splits or deletes ${glob}, so it holds that file alone until it merges`;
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

/**
 * Whether two scopes may write the same file under the rules: some path matches both (scopesOverlap), or both lie in
 * the exclusive paths and share a folder (foldersOverlap), since exclusive files such as migrations are ordered by
 * folder, not by name (FIX-150).
 */
export function scopesMeet(a: Scope, b: Scope, rules: ConcurrencyRules): boolean {
  if (scopesOverlap(a, b)) return true;
  return foldersOverlap(a, b) && within(a, rules.exclusive) && within(b, rules.exclusive);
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
  if (!scopesMeet(a, b, rules)) return { kind: "none" };
  const r = region(a, b);
  // A mergeable file one of them moves, splits or deletes stays that card's alone too (boros#1426).
  if (within(r, rules.mergeable)) return restructureLock(a, b, ca, cb) ?? { kind: "none" };
  if (onlyNewMigrations(a, b, r, rules)) return { kind: "none" };
  if (
    touchesExclusive(r, rules) ||
    (within(r, rules.exclusive) && (touchesExclusive(a, rules) || touchesExclusive(b, rules)))
  )
    return { kind: "lock", region: r, why: "exclusive path" };
  const refactor = [ca, cb].find((h) => h.card?.type === "refactor");
  if (refactor)
    return { kind: "lock", region: r, why: `${refactor.id} is a refactor that may move or split files` };
  const moved = restructureLock(a, b, ca, cb);
  if (moved) return moved;
  if (shared.size > 0)
    return {
      kind: "lock",
      region: r,
      why: `both plans name ${[...shared].map((s) => `\`${s}\``).join(", ")}`,
    };
  // A card that only waits writes nothing: sharing with it is never over a limit (boros#1426).
  if (sharedLimit(r, rules).limit <= 1 && ca.writing !== false && cb.writing !== false)
    return { kind: "lock", region: r, why: "shared file" };
  return { kind: "shared", region: r };
}

/**
 * The lock of a file one of two cards moves, splits or deletes (HEART-169), whatever its path: a merge cannot follow
 * it. Null when neither restructures a file both scopes may write.
 */
function restructureLock(a: Scope, b: Scope, ca: Holder, cb: Holder): OverlapKind | null {
  for (const h of [ca, cb])
    for (const m of restructured(h))
      if (scopesOverlap(m, a) && scopesOverlap(m, b))
        return { kind: "lock", region: m, why: restructureWhy(h.id, m.glob) };
  return null;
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
              sharedLimit(k.region, rules).limit <= 1 && k.why === "shared file"
                ? `its write scope overlaps ${h.id} (${k.region.glob})`
                : `it must not share ${k.region.glob} with ${h.id}: ${k.why}`,
          };
      }
  }
  // Shared files: at most the region's limit of writing cards on each; cards that only wait never count (boros#1426).
  for (const s of candidate.scopes)
    for (const h of holders) {
      if (h.id === candidate.id || h.writing === false) continue;
      for (const t of h.scopes) {
        const k = overlapKind(s, t, candidate, h, rules, new Set());
        if (k.kind !== "shared") continue;
        const on = holders.filter(
          (x) =>
            x.id !== candidate.id &&
            x.writing !== false &&
            x.scopes.some((y) => overlapKind(k.region, y, candidate, x, rules, new Set()).kind !== "none"),
        );
        const { limit, setting } = sharedLimit(k.region, rules);
        if (on.length >= limit)
          return {
            regions: [k.region],
            until: on.map((x) => x.id).join(" or "),
            reason: `${on.length} cards already write ${k.region.glob} (${on.map((x) => x.id).join(", ")}), the limit of ${setting} (${limit})`,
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
