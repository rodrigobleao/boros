import { mkdir, rename, rm } from "node:fs/promises";
import { dirname } from "node:path";
import { type Bound, outputInside } from "./git.ts";

/**
 * How git is asked for the patch. It is the same on every machine: no program of the machine
 * rewrites the files first, paths are written as they are, and a file that moved is said to have
 * moved, so that its lines do not count as new.
 */
const PLAIN = ["--no-color", "--no-ext-diff", "--no-textconv", "--find-renames"];

/** Paths with letters of any alphabet are written as they are, and not as numbers between quotes. */
const AS_THEY_ARE = ["-c", "core.quotepath=off"];

/**
 * Writes into a file what a candidate of a stream changes compared with where its branch left the
 * trunk: the commits of the earlier steps, and what the candidate holds on top of them. It is a
 * patch, as `git diff` prints one, between two commits: the files of the workspace are not read
 * for it, so what is written there after the candidate was taken is not in it.
 *
 * Git writes the file itself, whole, and it takes the place of the one before in one move, so
 * whoever reads it never finds half of one.
 */
export async function writePatch(
  checkout: Bound,
  candidate: string,
  trunk: string,
  into: string,
): Promise<void> {
  const draft = `${into}.draft`;
  await mkdir(dirname(into), { recursive: true });
  try {
    const fork = await outputInside(checkout, ["merge-base", candidate, trunk]);
    await outputInside(checkout, [...AS_THEY_ARE, "diff", ...PLAIN, `--output=${draft}`, fork, candidate]);
    await rename(draft, into);
  } finally {
    // unobservable: a draft is left only by a git that failed halfway, and nothing here makes it fail there
    await rm(draft, { force: true });
  }
}
