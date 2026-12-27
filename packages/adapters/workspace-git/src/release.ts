import { rm } from "node:fs/promises";
import { join } from "node:path";
import type { StreamId } from "@boros/kernel";
import { forget } from "./candidate.ts";
import { exportOf } from "./export.ts";
import { branchRef, git } from "./git.ts";
import { forgetPassedFiles } from "./passed-files.ts";
import { patchBeside } from "./patch.ts";
import { keptOf } from "./replant.ts";
import { forgetSealed } from "./seal.ts";
import { shelfRef } from "./shelf.ts";

/** What a stream leaves on the machine besides its commits. */
export type Leftovers = {
  /** The folder that its agents worked in. */
  readonly workspace: string;
  /** The copy of its files that its gates read, when they run in a container. */
  readonly exported: string;
  /** The file that told its gates what it changes. */
  readonly patch: string;
  readonly branch: string;
};

export function leftoversOf(workspacesDir: string, stream: StreamId, branch: string): Leftovers {
  const exported = exportOf(workspacesDir, stream);
  return { workspace: join(workspacesDir, stream), exported, patch: patchBeside(exported), branch };
}

/**
 * Gives back what a stream worked in, once its commits are in the trunk: its workspace, the copy
 * and the patch that its gates read, the candidate and the mark of a seal that the repository kept
 * of it, and its branch, whose commits the trunk now holds. The workspace of a project with its
 * packages installed is most of a gigabyte, and a stream that is in the trunk never works again.
 * Any of these may be gone already, because the order that leads here may be given twice: nothing
 * of this fails for what is not there.
 */
export async function release(repository: string, left: Leftovers): Promise<void> {
  await rm(left.workspace, { recursive: true, force: true });
  await rm(left.exported, { recursive: true, force: true });
  await rm(left.patch, { force: true });
  // The repository forgets a workspace whose folder is gone.
  await git(repository, ["worktree", "prune"]);
  await git(repository, ["update-ref", "-d", branchRef(left.branch)]);
  await git(repository, ["update-ref", "-d", keptOf(left.branch)]);
  await forget(repository, left.branch);
  await forgetSealed(repository, left.branch);
  await forgetPassedFiles(repository, left.branch);
  // The folder of a shelved stream is brought back before it enters, so no shelf is kept by then. This holds it to that.
  await git(repository, ["update-ref", "-d", shelfRef(left.branch)]);
}
