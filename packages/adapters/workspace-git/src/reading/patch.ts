import { mkdir, mkdtemp, readFile, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type AddedLine, addedLinesOfPatch } from "@boros/kernel";
import { type Bound, outputInside } from "../shared/git.ts";

/** How the file that holds the change of a stream is named, beside the copy of its files. */
const PATCH_SUFFIX = ".patch";

/** The file that holds the change of a stream, beside the folder that holds the copy of its files. */
export function patchBeside(exported: string): string {
  return `${exported}${PATCH_SUFFIX}`;
}

export function draftBesidePatch(patch: string): string {
  return `${patch}.draft`;
}

/**
 * How git is asked for the patch. It is the same on every machine: no program of the machine
 * rewrites the files first, paths are written as they are, and a file that moved is said to have
 * moved, so that its lines do not count as new.
 */
const PLAIN = ["--no-color", "--no-ext-diff", "--no-textconv", "--find-renames"];

/**
 * Nothing that changed is left out of it. Every git of boros is told to ask no repository inside a
 * workspace what changed in it, and git then leaves a link to one out of what it compares. Here it
 * is told not to: two commits are compared, and nothing is asked of any folder.
 *
 * And every file is compared line by line. Git says only that a file differs when it takes it for
 * no text, and it does when a `.gitattributes` of the workspace says so, or for one byte in the
 * file: either way a run would choose which of its lines the gates that read the patch never see.
 */
const WHOLE = ["--ignore-submodules=none", "--text"];

export const PATCH_OF_EVERY_CHANGE = [...PLAIN, ...WHOLE];

/** Paths with letters of any alphabet are written as they are, and not as numbers between quotes. */
const AS_THEY_ARE = ["-c", "core.quotepath=off"];

export async function writePatch(
  checkout: Bound,
  candidate: string,
  under: string,
  into: string,
): Promise<void> {
  const draft = draftBesidePatch(into);
  await mkdir(dirname(into), { recursive: true });
  try {
    const between = [...PATCH_OF_EVERY_CHANGE, `--output=${draft}`, under, candidate];
    await outputInside(checkout, [...AS_THEY_ARE, "diff", ...between]);
    await rename(draft, into);
  } finally {
    // unobservable: fence: a draft is left only by a git that failed halfway, and nothing here makes it fail there
    await rm(draft, { force: true });
  }
}

const ADDED_FOLDER_PREFIX = "boros-added-";
const ADDED_PATCH_FILE = "candidate.patch";

export async function addedLinesOf(checkout: Bound, candidate: string, under: string): Promise<AddedLine[]> {
  const folder = await mkdtemp(join(tmpdir(), ADDED_FOLDER_PREFIX));
  try {
    const into = join(folder, ADDED_PATCH_FILE);
    await writePatch(checkout, candidate, under, into);
    return addedLinesOfPatch(await readFile(into, "utf8"));
  } finally {
    await rm(folder, { recursive: true });
  }
}
