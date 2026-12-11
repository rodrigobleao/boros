import {
  addedMigrations,
  duplicateMigrations,
  numberMigrations,
  type Renumbering,
  touchedRegistries,
} from "../../db/migration-numbering";
import { addedAdrs, duplicateAdrs, numberAdrs } from "../../docs/adr-numbering";
import type { Git } from "../../git";

/** How bringing a branch up to date before its merge ended. */
export type UpToDate = { ok: true; renumbered: Renumbering[] } | { ok: false; why: string };

/**
 * Bring a card's branch onto `base` right before it merges, inside the merge lock (FIX-108, ADR 0057): its new
 * migrations take the numbers that follow `base`'s highest (in merge order), their registries merge with git's union
 * driver, then the branch is rebased. Its new ADRs whose number the default branch already holds take the next free
 * one, their links rewritten (HEART-113). Fails on a conflict, or when two migrations or two ADRs of a folder would
 * share a number.
 */
export async function bringUpToDate(
  git: Git,
  worktree: string,
  base: string,
  message: string,
): Promise<UpToDate> {
  const renumbered = [
    ...(await numberMigrations(git, worktree, base, message)),
    ...(await numberAdrs(git, worktree, base, message)),
  ];
  for (const registry of await touchedRegistries(git, worktree, base)) await git.unionMerge(registry);
  if (!(await git.rebase(base))) return { ok: false, why: "conflict" };
  // Only the folders this branch adds to: a duplicate already on the default branch is not this card's to fix.
  const folders = new Set((await addedMigrations(git, base)).map((m) => m.folder));
  const twice = folders.size === 0 ? [] : await duplicateMigrations(git, "HEAD", folders);
  if (twice.length > 0) return { ok: false, why: `migration numbers taken twice: ${twice.join(", ")}` };
  const adrFolders = new Set((await addedAdrs(git, base)).map((a) => a.folder));
  const adrTwice = adrFolders.size === 0 ? [] : await duplicateAdrs(git, "HEAD", adrFolders);
  if (adrTwice.length > 0) return { ok: false, why: `ADR numbers taken twice: ${adrTwice.join(", ")}` };
  return { ok: true, renumbered };
}
