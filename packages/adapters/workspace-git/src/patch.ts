import { mkdir, mkdtemp, readFile, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type AddedLine, addedLinesOfPatch } from "@boros/kernel";
import { type Bound, gitOutput, outputInside } from "./git.ts";

/** How the file that holds the change of a stream is named, beside the copy of its files. */
const PATCH_SUFFIX = ".patch";

/** The file that holds the change of a stream, beside the folder that holds the copy of its files. */
export function patchBeside(exported: string): string {
  return `${exported}${PATCH_SUFFIX}`;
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
    const between = [...PLAIN, ...WHOLE, `--output=${draft}`, fork, candidate];
    await outputInside(checkout, [...AS_THEY_ARE, "diff", ...between]);
    await rename(draft, into);
  } finally {
    // unobservable: fence: a draft is left only by a git that failed halfway, and nothing here makes it fail there
    await rm(draft, { force: true });
  }
}

const ADDED_FOLDER_PREFIX = "boros-added-";
const BROUGHT_FOLDER_PREFIX = "boros-brought-";
const TEMPORARY_PATCH_FILE = "candidate.patch";

async function readPatchWrittenInTemporaryFolder(
  folderPrefix: string,
  writeInto: (path: string) => Promise<unknown>,
): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), folderPrefix));
  try {
    const into = join(folder, TEMPORARY_PATCH_FILE);
    await writeInto(into);
    return await readFile(into, "utf8");
  } finally {
    await rm(folder, { recursive: true });
  }
}

export async function addedLinesOf(checkout: Bound, candidate: string, trunk: string): Promise<AddedLine[]> {
  const patch = await readPatchWrittenInTemporaryFolder(ADDED_FOLDER_PREFIX, (into) =>
    writePatch(checkout, candidate, trunk, into),
  );
  return addedLinesOfPatch(patch);
}

// why: git writes longer short names as a repository grows, so the same patch would read otherwise later; held by "is the same text when the repository would shorten names to another length"
const WHOLE_NAMES_OF_CONTENTS = "--full-index";

export function patchBetweenCommits(repository: string, before: string, after: string): Promise<string> {
  const compared = [...AS_THEY_ARE, "diff", ...PLAIN, ...WHOLE, WHOLE_NAMES_OF_CONTENTS];
  return readPatchWrittenInTemporaryFolder(BROUGHT_FOLDER_PREFIX, (into) =>
    gitOutput(repository, [...compared, `--output=${into}`, before, after]),
  );
}
