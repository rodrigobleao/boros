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
export type UpToDate =
  | { ok: true; renumbered: Renumbering[] }
  | {
      ok: false;
      why: string;
      /**
       * Set when the rebase conflicts even with the branch squashed into one commit (FIX-238): the files it conflicts
       * on, for the card's fang to resolve. The rebase is left and the branch stays squashed.
       */
      conflicts?: string[];
    };

/**
 * Bring a card's branch onto `base` right before it merges, inside the merge lock (FIX-108, ADR 0057): its new
 * migrations take the numbers that follow `base`'s highest (in merge order), their registries merge with git's union
 * driver, then the branch is rebased; when a plain rebase conflicts, the branch is squashed into one commit (cards
 * merge by squash anyway) and rebased again (FIX-238). Its new ADRs whose number the default branch already holds take the next free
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
  if (!(await git.rebase(base))) {
    const conflicts = await squashRebase(git, base, message);
    if (conflicts.length > 0) return { ok: false, why: "conflict", conflicts };
  }
  // Only the folders this branch adds to: a duplicate already on the default branch is not this card's to fix.
  const folders = new Set((await addedMigrations(git, base)).map((m) => m.folder));
  const twice = folders.size === 0 ? [] : await duplicateMigrations(git, "HEAD", folders);
  if (twice.length > 0) return { ok: false, why: `migration numbers taken twice: ${twice.join(", ")}` };
  const adrFolders = new Set((await addedAdrs(git, base)).map((a) => a.folder));
  const adrTwice = adrFolders.size === 0 ? [] : await duplicateAdrs(git, "HEAD", adrFolders);
  if (adrTwice.length > 0) return { ok: false, why: `ADR numbers taken twice: ${adrTwice.join(", ")}` };
  return { ok: true, renumbered };
}

/**
 * Squash the branch into one commit and rebase it onto `base`. Resolves with the files it conflicts on, empty when it
 * applied; a conflicted rebase is left, so the branch stays squashed.
 */
async function squashRebase(git: Git, base: string, message: string): Promise<string[]> {
  const fork = await git.run("merge-base", "HEAD", base);
  await git.run("reset", "--soft", fork);
  await git.run("commit", "--allow-empty", "-m", message);
  const r = await git.tryRun("rebase", base);
  if (r.ok) return [];
  const conflicts = (await git.tryRun("diff", "--name-only", "--diff-filter=U")).out
    .split("\n")
    .filter((f) => f !== "");
  await git.tryRun("rebase", "--abort");
  if (conflicts.length === 0) throw new Error(`rebasing onto ${base} failed: ${r.out.slice(0, 500)}`);
  return conflicts;
}

/**
 * The files a conflict resolution changed beyond the conflicts (FIX-238): where the resolved commit differs from git's
 * own merge of `card` (the branch before it was rebased) onto `base`, leaving out the files that merge conflicts on.
 * Null when git cannot tell (a git without `merge-tree --write-tree`): then every file counts as changed.
 */
export async function resolutionChanges(
  git: Git,
  card: string,
  base: string,
  resolved = "HEAD",
): Promise<string[] | null> {
  const merged = await git.tryRun("merge-tree", "--write-tree", "--name-only", "--no-messages", base, card);
  const [tree, ...conflicted] = merged.out.split("\n").filter((l) => l !== "");
  if (!tree || !/^[0-9a-f]{40,64}$/.test(tree)) return null;
  const changed = (await git.run("diff", "--name-only", "--no-renames", tree, `${resolved}^{tree}`))
    .split("\n")
    .filter((f) => f !== "");
  const conflicts = new Set(conflicted);
  return changed.filter((f) => !conflicts.has(f));
}
