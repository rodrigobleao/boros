import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import type { StreamId } from "@boros/kernel";
import { type Bound, gitOutput } from "../shared/git.ts";
import { removeFolder } from "../shared/remove.ts";
import { pathsOfIndexEntries } from "./marks.ts";

/** The variable that tells git to use an index other than the one of the checkout. */
export const INDEX_VARIABLE = "GIT_INDEX_FILE";

/**
 * The folder, beside the workspaces, that holds the files of the candidate of each stream. No
 * stream can have this name: the name of a stream starts with a letter or a digit.
 */
export const EXPORTS_FOLDER = ".exports";

/** The folder that holds the copy of the files of the candidate of a stream. */
export function exportOf(workspacesDir: string, stream: StreamId): string {
  return join(workspacesDir, EXPORTS_FOLDER, stream);
}

export function indexBesideExport(exported: string): string {
  return `${exported}.index`;
}

/**
 * Writes the files of a commit into a folder: the ones of a candidate, for the gates that run in a
 * container. The folder is emptied first.
 *
 * It is worked out in an index of its own, which is read from the commit. The files of the
 * workspace are not read for it, and its index and its branch are left as they are.
 */
export async function exportTree(
  checkout: Bound,
  commit: string,
  into: string,
  onlyMatching?: string,
): Promise<void> {
  const index = indexBesideExport(into);
  const own = { [INDEX_VARIABLE]: index };
  await removeFolder(into);
  await rm(index, { force: true });
  await mkdir(into, { recursive: true });
  try {
    await gitOutput(checkout.workTree, ["read-tree", commit], checkout, own);
    const which =
      onlyMatching === undefined ? ["--all"] : ["--", ...(await pathsMatching(checkout, own, onlyMatching))];
    await gitOutput(checkout.workTree, ["checkout-index", `--prefix=${into}/`, ...which], checkout, own);
  } finally {
    await rm(index, { force: true });
  }
}

async function pathsMatching(
  checkout: Bound,
  own: Readonly<Record<string, string>>,
  pattern: string,
): Promise<string[]> {
  const asked = ["ls-files", "--stage", "-z", pattern];
  return pathsOfIndexEntries(await gitOutput(checkout.workTree, asked, checkout, own));
}
