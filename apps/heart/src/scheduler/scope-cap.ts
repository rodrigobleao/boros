import picomatch from "picomatch";
import { parseScope } from "./scope";

/**
 * The write scope cap (HEART-114): a Ready card writes at most `scheduler.scopeCap` scope entries. A wider card
 * holds files other cards wait for, so the head may not create or promote one, and the heart splits one that is
 * Ready (pipeline/replan.ts) before it starts. A folder glob (`dir/**`) counts as the files it matches on the default
 * branch when they are known (HEART-160): one entry over a whole folder holds as much as listing its files.
 */

/** How many files a folder glob of a write scope matches, or null when unknown (it then counts once). */
export type GlobFiles = (entry: string) => number | null;

/** Whether a scope entry is a folder glob: a pattern with `**`, which may write a whole folder. */
export function isFolderGlob(glob: string): boolean {
  return glob.includes("**");
}

/**
 * How a card of `repo` counts its folder globs: as the tracked files of their repository they match (`filesOf`
 * gives a repository's files, null when they cannot be listed).
 */
export function globFiles(repo: string, filesOf: (repo: string) => readonly string[] | null): GlobFiles {
  return (entry) => {
    const scope = parseScope(entry, repo);
    if (!isFolderGlob(scope.glob)) return null;
    const files = filesOf(scope.repo);
    if (!files) return null;
    const match = picomatch(scope.glob.replace(/^\.\//, ""), { dot: true });
    return files.filter((f) => match(f)).length;
  };
}

/**
 * How many entries a write scope holds, each counted once; a folder glob counts as the files it matches (at least
 * one) when `files` knows them, else once.
 */
export function scopeSize(writeScope: readonly string[], files?: GlobFiles): number {
  let size = 0;
  for (const entry of new Set(writeScope)) size += Math.max(1, files?.(entry) ?? 1);
  return size;
}

/** Whether a write scope is above the cap. */
export function overCap(writeScope: readonly string[], cap: number, files?: GlobFiles): boolean {
  return scopeSize(writeScope, files) > cap;
}

/** Why a card above the cap is refused: names the card, its count and the cap. */
export function capReason(
  card: { id: string; writeScope: readonly string[] },
  cap: number,
  files?: GlobFiles,
): string {
  const size = scopeSize(card.writeScope, files);
  const folders =
    size > new Set(card.writeScope).size ? " (a folder glob counts as the files it matches)" : "";
  return `${card.id}'s write scope has ${size} entries${folders}, above scheduler.scopeCap (${cap}): split it into cards of at most ${cap} entries each, chained by dependsOn`;
}

/**
 * The reason to refuse cards a head creates or promotes, or null when every one is within the cap. Backlog cards
 * (no write scope yet) are never above it.
 */
export function refuseOverCap(
  cards: ReadonlyArray<{ id: string; writeScope?: readonly string[] }>,
  cap: number,
  files?: GlobFiles,
): string | null {
  const over = cards.flatMap((c) =>
    c.writeScope && overCap(c.writeScope, cap, files)
      ? [capReason({ id: c.id, writeScope: c.writeScope }, cap, files)]
      : [],
  );
  return over.length > 0 ? `${over.join("; ")}.` : null;
}
