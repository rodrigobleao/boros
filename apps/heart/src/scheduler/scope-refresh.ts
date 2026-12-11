import picomatch from "picomatch";
import { numberedMigration } from "../db/migration-numbering";
import { ALWAYS_EXCLUSIVE_PATHS, NEVER_LOCK_PATHS, region, within } from "./concurrency";
import { parseScope, scopesOverlap } from "./scope";
import { isFolderGlob } from "./scope-cap";

/**
 * What became of a plain path of a write scope on the default branch since the card was planned (FIX-107).
 * - `unchanged`: it is there, as planned.
 * - `new`: it was not on the default branch when the card was planned either: a file the card creates.
 * - `split`: it is still there, but a merge moved part of it into other files (`into`).
 * - `moved`: a merge deleted it and its content went to `to` (a rename or a split).
 * - `deleted`: a merge deleted it and nothing took its content.
 * - `ambiguous`: a merge deleted it and files took part of its content, none clearly: `candidates`.
 */
export type PathFate =
  | { kind: "unchanged" }
  | { kind: "new" }
  | { kind: "split"; into: string[] }
  | { kind: "moved"; to: string[] }
  | { kind: "deleted" }
  | { kind: "ambiguous"; candidates: string[] };

/** How the refresh reads a repository's default branch. */
export interface ScopeHistory {
  /** What became of a plain path since the card was planned. */
  fate(path: string): Promise<PathFate>;
  /** Whether a release assembles the file from fragments: no card ever writes it (e.g. brain/CHANGELOG.md). */
  assembled(path: string): boolean;
}

/** One path of a write scope the refresh changed, as the card's log and the undo log tell it. */
export type ScopeChange =
  | { path: string; kind: "assembled" }
  | { path: string; kind: "split"; into: string[] }
  | { path: string; kind: "moved"; to: string[] }
  | { path: string; kind: "deleted" };

export interface ScopeRefresh {
  /** The write scope with every change applied; an ambiguous path stays as it was until the judge decides it. */
  scope: string[];
  changes: ScopeChange[];
  /** Deleted paths whose successor is not clear: the judge decides each. */
  ambiguous: Array<{ path: string; candidates: string[] }>;
  /** The refresh left the card without any path: the judge decides what happens to it. */
  emptied: boolean;
  /**
   * The folders a split's successors went to, each written as `<dir>/**` instead of the list (HEART-114), with the
   * successors it stands for: narrowed to those the card names (narrowScope), or by the judge when it starts.
   */
  families: Family[];
}

/**
 * A split's successors in one folder (`members`), written in a write scope as `glob` (`<dir>/**`); or a folder glob
 * other cards also write, with the files it matches (HEART-160), and `why` it is narrowed.
 */
export interface Family {
  glob: string;
  members: string[];
  /** Why the folder is narrowed when it is not a split's successors: the judge is told. */
  why?: string;
}

/** A card as contestedFolders reads it. */
interface ScopeOwner {
  id: string;
  repo: string;
  writeScope: readonly string[];
}

/**
 * The folder globs (`dir/**`) of a card's write scope that other Ready or running cards (`others`) also write
 * (HEART-160), each as a family of the tracked files (`files`, of the card's repository) it matches: one entry over a
 * whole folder holds every file in it, and an aged card's reservation would hold them all. A folder that matches no
 * file, holds only files a merge resolves (changelogs, lockfiles) or migrations (kept as they are: adding one is
 * free, editing one exclusive), or that only meets the others in such files, is left alone, as are `skip`'s entries.
 */
export function contestedFolders(
  card: ScopeOwner,
  others: readonly ScopeOwner[],
  files: readonly string[],
  skip: (entry: string) => boolean = () => false,
): Family[] {
  const out: Family[] = [];
  const left = [...NEVER_LOCK_PATHS, ...ALWAYS_EXCLUSIVE_PATHS];
  const exclusive = picomatch(ALWAYS_EXCLUSIVE_PATHS, { dot: true });
  for (const entry of card.writeScope) {
    const scope = parseScope(entry, card.repo);
    if (scope.repo !== card.repo || !isFolderGlob(scope.glob) || skip(entry) || within(scope, left)) continue;
    const match = picomatch(scope.glob.replace(/^\.\//, ""), { dot: true });
    const members = files
      .filter((f) => match(f))
      .map((f) => (entry === scope.glob ? f : `${scope.repo}:${f}`));
    // A folder holding migrations stays whole: its cards add migrations, which narrowing would forbid.
    if (members.length === 0 || members.some((m) => exclusive(m.replace(/^[^:/]+:/, "")))) continue;
    const writers = others.filter(
      (o) =>
        o.id !== card.id &&
        o.writeScope.some((w) => {
          const theirs = parseScope(w, o.repo);
          return scopesOverlap(scope, theirs) && !within(region(scope, theirs), NEVER_LOCK_PATHS);
        }),
    );
    if (writers.length === 0) continue;
    out.push({
      glob: entry,
      members,
      why: `other Ready or running cards also write in it (${writers.map((w) => w.id).join(", ")}): the whole folder would keep them waiting`,
    });
  }
  return out;
}

/** Whether a scope entry is a glob: a pattern for files that may not exist yet, never refreshed. */
export function isGlob(path: string): boolean {
  return /[*?[\]{}!]/.test(path);
}

/**
 * Bring a card's write scope up to date with the default branch (FIX-107). Paths of the card's repository only;
 * globs, paths of other repositories and `keep` (paths the judge chose to keep) stay as they are. A path a release
 * assembles is dropped; a path split or moved by a merge lists its successors; a path deleted with no successor is
 * dropped. Nothing is added but the successors of a path the card already had.
 *
 * A path that is not a migration never gains existing numbered migrations as successors (FIX-134): a merge that
 * splits a migrations registry into `migrations/NNNN-what.ts` files would otherwise give the card every existing
 * migration, and editing those is exclusive. The card gains a new-migration pattern instead,
 * `migrations/*-<migrationName>.<ext>`, which only adds a migration and runs beside other cards (FIX-108).
 */
export async function refreshScope(
  writeScope: string[],
  repo: string,
  history: ScopeHistory,
  keep: ReadonlySet<string> = new Set(),
  migrationName = "new",
): Promise<ScopeRefresh> {
  const scope: string[] = [];
  const changes: ScopeChange[] = [];
  const ambiguous: ScopeRefresh["ambiguous"] = [];
  const families: Family[] = [];
  const add = (...paths: string[]) => {
    for (const p of paths) if (!scope.includes(p)) scope.push(p);
  };
  for (const entry of writeScope) {
    const { repo: entryRepo, glob } = parseScope(entry, repo);
    const path = glob.replace(/^\.\//, "");
    if (entryRepo !== repo || isGlob(path) || keep.has(entry)) {
      add(entry);
      continue;
    }
    if (history.assembled(path)) {
      changes.push({ path: entry, kind: "assembled" });
      continue;
    }
    const fate = await history.fate(path);
    const successors = (paths: string[]) =>
      numberedMigration(path) ? paths : newMigrationsFor(paths, migrationName);
    const named = (paths: string[]) =>
      successors(paths).map((p) => (entry === glob ? p : `${entryRepo}:${p}`));
    // A split's successors in one folder are that folder, never the list of its files (HEART-114).
    const grouped = (paths: string[]) => {
      const g = groupSuccessors(named(paths));
      for (const f of g.families) if (!families.some((x) => x.glob === f.glob)) families.push(f);
      return g.paths;
    };
    switch (fate.kind) {
      case "unchanged":
      case "new":
        add(entry);
        break;
      case "split": {
        const into = grouped(fate.into);
        add(entry, ...into);
        changes.push({ path: entry, kind: "split", into });
        break;
      }
      case "moved": {
        const to = grouped(fate.to);
        add(...to);
        changes.push({ path: entry, kind: "moved", to });
        break;
      }
      case "deleted":
        changes.push({ path: entry, kind: "deleted" });
        break;
      case "ambiguous":
        add(entry);
        ambiguous.push({ path: entry, candidates: named(fate.candidates) });
        break;
    }
  }
  // Only what the refresh took away can leave a card empty: a card planned without a scope stays as it was.
  const emptied = writeScope.length > 0 && scope.length === 0;
  return { scope, changes, ambiguous, emptied, families };
}

/**
 * Successors with every folder that took two or more of them written as `<dir>/**` (HEART-114), where the first of
 * them stood; a lone successor, a glob (a new-migration pattern) and files at the repository's root stay as they are.
 */
export function groupSuccessors(paths: string[]): { paths: string[]; families: Family[] } {
  const byDir = new Map<string, string[]>();
  for (const p of paths) {
    if (isGlob(p)) continue;
    const dir = dirOf(p);
    if (dir === null) continue;
    byDir.set(dir, [...(byDir.get(dir) ?? []), p]);
  }
  const families: Family[] = [];
  const out: string[] = [];
  for (const p of paths) {
    const dir = isGlob(p) ? null : dirOf(p);
    const members = dir === null ? undefined : byDir.get(dir);
    if (dir === null || !members || members.length < 2) {
      if (!out.includes(p)) out.push(p);
      continue;
    }
    const glob = `${dir}/**`;
    if (!out.includes(glob)) {
      out.push(glob);
      families.push({ glob, members });
    }
  }
  return { paths: out, families };
}

/** A path's folder, keeping a repository prefix (`web:src`); null at the repository's root. */
function dirOf(path: string): string | null {
  const at = path.lastIndexOf("/");
  return at <= 0 || path.slice(0, at).endsWith(":") ? null : path.slice(0, at);
}

/** What a card says it is about: the text its successors are named in. */
export function cardText(card: { title: string; description?: string; acceptance: string[] }): string {
  return [card.title, card.description ?? "", ...card.acceptance].join("\n");
}

/**
 * The members of a family a card's text names: by path (`src/heart/actions.ts`), by a path's end
 * (`heart/actions.ts`) or by file name (`actions.ts`). A repository prefix is ignored.
 */
export function namedMembers(text: string, members: string[]): string[] {
  const tokens = new Set(
    (text.match(/[\w@.-]+(?:\/[\w@.-]+)*\.\w+/g) ?? []).map((t) => t.replace(/^\.\//, "")),
  );
  return members.filter((m) => {
    const path = m.replace(/^[^:/]+:/, "");
    for (const t of tokens) if (path === t || path.endsWith(`/${t}`)) return true;
    return false;
  });
}

/** A family narrowed in a write scope, or left as `<dir>/**` because the card names none of it. */
export type Narrowing =
  | { kind: "narrowed"; glob: string; to: string[] }
  | { kind: "provisional"; family: Family };

/**
 * Narrow a write scope that holds a family (its `<dir>/**`, or every one of its members) to the members the card's
 * text names (HEART-114), in the family's place; the card's other paths stay. A card that names none keeps the
 * family as `<dir>/**`, provisionally: the judge narrows it when the card starts.
 */
export function narrowScope(
  writeScope: string[],
  text: string,
  families: Family[],
): { scope: string[]; narrowings: Narrowing[] } {
  let scope = [...writeScope];
  const narrowings: Narrowing[] = [];
  for (const family of families) {
    const holdsGlob = scope.includes(family.glob);
    const holdsAll = family.members.length > 0 && family.members.every((m) => scope.includes(m));
    if (!holdsGlob && !holdsAll) continue;
    const named = namedMembers(text, family.members);
    const replaced = new Set([family.glob, ...(holdsAll ? family.members : [])]);
    const at = scope.findIndex((p) => replaced.has(p));
    const rest = scope.filter((p) => !replaced.has(p));
    const put = named.length > 0 ? named : [family.glob];
    const before = scope.slice(0, at).filter((p) => !replaced.has(p)).length;
    scope = [...rest.slice(0, before), ...put.filter((p) => !rest.includes(p)), ...rest.slice(before)];
    narrowings.push(
      named.length > 0 ? { kind: "narrowed", glob: family.glob, to: named } : { kind: "provisional", family },
    );
  }
  return { scope, narrowings };
}

/** One line per narrowing, for the card's log and the undo log. */
export function describeNarrowings(narrowings: Narrowing[]): string[] {
  return narrowings.map((n) =>
    n.kind === "narrowed"
      ? `${n.glob}: narrowed to what the card names, ${n.to.join(", ")}`
      : `${n.family.glob}: kept for now, the card names none of its ${n.family.members.length} files; the judge narrows it when the card starts`,
  );
}

/**
 * Successors with every existing numbered migration replaced by the pattern of a new one in the same folder
 * (`<dir>/migrations/*-<name>.<ext>`), once per folder and extension, where the first of them stood.
 */
function newMigrationsFor(paths: string[], name: string): string[] {
  const out: string[] = [];
  for (const p of paths) {
    const m = numberedMigration(p);
    const next = m ? `${m.folder}/*-${name}${/\.[^.]+$/.exec(m.rest)?.[0] ?? ""}` : p;
    if (!out.includes(next)) out.push(next);
  }
  return out;
}

/** One line per change, for the card's log and the undo log. */
export function describeChanges(changes: ScopeChange[]): string[] {
  return changes.map((c) => {
    switch (c.kind) {
      case "assembled":
        return `${c.path}: dropped, a release assembles it from fragments`;
      case "split":
        return `${c.path}: split by a merge, now also ${c.into.join(", ")}`;
      case "moved":
        return `${c.path}: moved by a merge to ${c.to.join(", ")}`;
      case "deleted":
        return `${c.path}: dropped, a merge deleted it with no successor`;
    }
    return c satisfies never;
  });
}
