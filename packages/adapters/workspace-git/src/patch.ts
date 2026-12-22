import { mkdir, rename, rm } from "node:fs/promises";
import { dirname } from "node:path";
import { INDEX_VARIABLE } from "./export.ts";
import { type Bound, gitOutput } from "./git.ts";

/**
 * How git is asked for the patch. It is the same on every machine: no program of the machine
 * rewrites the files first, paths are written as they are, and a file that moved is said to have
 * moved, so that its lines do not count as new.
 */
const PLAIN = ["--no-color", "--no-ext-diff", "--no-textconv", "--find-renames"];

/** Paths with letters of any alphabet are written as they are, and not as numbers between quotes. */
const AS_THEY_ARE = ["-c", "core.quotepath=off"];

/** The lock that git holds beside an index while it writes it. A git that was killed leaves it behind. */
const LOCK_SUFFIX = ".lock";

/**
 * Writes into a file what a workspace changes compared with where its branch left the trunk, as
 * sealing the step would commit it: the commits of the earlier steps, and what the workspace holds
 * now, with what is new and without what is gone or ignored. It is a patch, as `git diff` prints
 * one.
 *
 * Like the copy that the gates read, it is worked out in an index of its own, which starts from the
 * last commit: the index of the workspace, its files and its branch are left as they are. Git
 * writes the file itself, whole, and it takes the place of the one before in one move, so whoever
 * reads it never finds half of one.
 */
export async function writePatch(checkout: Bound, trunk: string, into: string): Promise<void> {
  const index = `${into}.index`;
  const draft = `${into}.draft`;
  const own = { [INDEX_VARIABLE]: index };
  await mkdir(dirname(into), { recursive: true });
  // One process works on a data folder at a time, so a lock that is there belongs to nobody.
  await rm(`${index}${LOCK_SUFFIX}`, { force: true });
  try {
    const fork = await gitOutput(checkout.workTree, ["merge-base", "HEAD", trunk], checkout);
    await gitOutput(checkout.workTree, ["read-tree", "HEAD"], checkout, own);
    await gitOutput(checkout.workTree, ["add", "--all"], checkout, own);
    const diff = [
      ...AS_THEY_ARE,
      "diff",
      // unobservable: the index was made from the files a moment ago, so it compares the same as they do
      "--cached",
      ...PLAIN,
      `--output=${draft}`,
      fork,
    ];
    await gitOutput(checkout.workTree, diff, checkout, own);
    await rename(draft, into);
  } finally {
    await rm(index, { force: true });
    // unobservable: a draft is left only by a git that failed halfway, and nothing here makes it fail there
    await rm(draft, { force: true });
  }
}
