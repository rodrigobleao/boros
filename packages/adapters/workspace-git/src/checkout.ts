import { existsSync, lstatSync } from "node:fs";
import { readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { type CommitId, CommitIdSchema, type StreamId } from "@boros/kernel";
import { type Bound, branchRef, git, gitOutput } from "./git.ts";
import { removeFolder } from "./remove.ts";

/** The file that ties a workspace to its data in the repository. */
const LINK = ".git";

/** Where a repository keeps the data of each of its workspaces, and in each the path of its link. */
const REGISTRY = "worktrees";
const LINK_PATH_FILE = "gitdir";

async function real(path: string): Promise<string | undefined> {
  try {
    return await realpath(path);
  } catch {
    return undefined;
  }
}

/**
 * The checkout at a path, as the repository knows it. The repository is asked, never the folder:
 * the folder is where an agent writes, and the repository is out of its reach.
 */
export async function checkoutAt(repository: string, path: string): Promise<Bound | undefined> {
  const wanted = await real(path);
  if (wanted === undefined) return undefined;
  for (const { gitDir, folder } of await recordsOf(repository)) {
    if ((await real(folder)) === wanted) return { gitDir, workTree: path };
  }
  return undefined;
}

type WorkspaceRecord = { readonly gitDir: string; readonly folder: string };

async function recordsOf(repository: string): Promise<WorkspaceRecord[]> {
  const registry = join(repository, REGISTRY);
  const names = await readdir(registry).catch(() => []);
  const records: WorkspaceRecord[] = [];
  for (const name of names) {
    const link = (await readFile(join(registry, name, LINK_PATH_FILE), "utf8").catch(() => "")).trim();
    const gitDir = join(registry, name);
    records.push({ gitDir, folder: resolve(gitDir, dirname(link)) });
  }
  return records;
}

async function realAsFarAsThere(path: string): Promise<string> {
  return (await real(path)) ?? join(await realAsFarAsThere(dirname(path)), basename(path));
}

export async function forgetRecordAt(repository: string, path: string): Promise<void> {
  const wanted = await realAsFarAsThere(path);
  for (const { gitDir, folder } of await recordsOf(repository)) {
    if ((await realAsFarAsThere(folder)) === wanted) await removeFolder(gitDir);
  }
}

// why: git counts a branch as held also in the middle of a rebase or a bisect, when the record names no branch; held by "lets a stream be opened again whose run left %s half done at the old path"
export async function forgetRecordsOfStreamWithoutFolder(
  repository: string,
  stream: StreamId,
): Promise<void> {
  for (const { gitDir, folder } of await recordsOf(repository)) {
    if (basename(folder) === stream && (await real(folder)) === undefined) await removeFolder(gitDir);
  }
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

/**
 * The commit that the branch of a stream is at. It is what the stream holds: the folder of its
 * workspace may be on another commit, when a git that nobody waits for any more left it there.
 */
export async function branchHead(repository: string, branch: string): Promise<CommitId> {
  return CommitIdSchema.parse(await gitOutput(repository, ["rev-parse", branchRef(branch)]));
}

/** Whether one commit of a repository has another among the commits it grew from, or is that commit. */
export async function isAncestor(repository: string, ancestor: string, descendant: string): Promise<boolean> {
  return (await git(repository, ["merge-base", "--is-ancestor", ancestor, descendant])).ok;
}
