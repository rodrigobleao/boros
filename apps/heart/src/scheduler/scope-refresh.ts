import { numberedMigration } from "../db/migration-numbering";
import { parseScope } from "./scope";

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
    switch (fate.kind) {
      case "unchanged":
      case "new":
        add(entry);
        break;
      case "split":
        add(entry, ...named(fate.into));
        changes.push({ path: entry, kind: "split", into: named(fate.into) });
        break;
      case "moved":
        add(...named(fate.to));
        changes.push({ path: entry, kind: "moved", to: named(fate.to) });
        break;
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
  return { scope, changes, ambiguous, emptied };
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
