import { existsSync, lstatSync } from "node:fs";
import { readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { type CommitId, CommitIdSchema, isAbsence } from "@boros/kernel";
import { readIfThere } from "../shared/absence.ts";
import { askGitAndRefuseCutAnswer, type Bound, branchRef, gitOutput, outputInside } from "../shared/git.ts";

/** The file that ties a workspace to its data in the repository. */
const LINK = ".git";

/** Where a repository keeps the data of each of its workspaces, and in each the path of its link. */
export const REGISTRY = "worktrees";
export const LINK_PATH_FILE = "gitdir";

export async function realPathIfThere(path: string): Promise<string | undefined> {
  return readIfThere(realpath(path));
}

/**
 * The checkout at a path, as the repository knows it. The repository is asked, never the folder:
 * the folder is where an agent writes, and the repository is out of its reach.
 */
export async function checkoutAt(repository: string, path: string): Promise<Bound | undefined> {
  const wanted = await realPathIfThere(path);
  if (wanted === undefined) return undefined;
  const registry = join(repository, REGISTRY);
  const names = await readdir(registry).catch((failure: unknown): string[] => {
    // why: a file in the place of the registry says nothing of the workspaces, and one taken for missing is made anew over its work; held by "fails the order when a file stands in the place of the registry, and keeps the work"
    if (isAbsence(failure)) return [];
    throw failure;
  });
  for (const name of names) {
    const link = ((await readIfThere(readFile(join(registry, name, LINK_PATH_FILE), "utf8"))) ?? "").trim();
    if (link !== "" && (await realPathIfThere(dirname(link))) === wanted) {
      return { gitDir: join(registry, name), workTree: path };
    }
  }
  return undefined;
}

/**
 * Puts the link of a workspace back as it must be. Boros does not need it, but the agent that works
 * in the folder does, to see what it changed. A run may have removed or replaced it.
 */
export async function restoreLink(checkout: Bound): Promise<void> {
  const link = join(checkout.workTree, LINK);
  const expected = `gitdir: ${checkout.gitDir}\n`;
  const isFile = existsSync(link) && lstatSync(link).isFile();
  if (isFile && (await readFile(link, "utf8")) === expected) return;
  await rm(link, { recursive: true, force: true });
  await writeFile(link, expected);
}

/** The commit that a checkout is on. */
export async function headOf(checkout: Bound): Promise<CommitId> {
  return CommitIdSchema.parse(await gitOutput(checkout.workTree, ["rev-parse", "HEAD"], checkout));
}

export async function commitWhereCheckoutLeftTrunk(
  checkout: Bound,
  trunk: string,
  commit = "HEAD",
): Promise<CommitId> {
  return CommitIdSchema.parse(await outputInside(checkout, ["merge-base", commit, trunk]));
}

/**
 * The commit that the branch of a stream is at. It is what the stream holds: the folder of its
 * workspace may be on another commit, when a git that nobody waits for any more left it there.
 */
export async function branchHead(repository: string, branch: string): Promise<CommitId> {
  return CommitIdSchema.parse(await gitOutput(repository, ["rev-parse", branchRef(branch)]));
}

/** Whether one commit of a repository has another among the commits it grew from, or is that commit. */
export async function isAncestor(repository: string, ancestor: string, descendant: string): Promise<boolean> {
  const question = ["merge-base", "--is-ancestor", ancestor, descendant];
  return (await askGitAndRefuseCutAnswer(repository, question)).ok;
}
