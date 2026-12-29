import { rm } from "node:fs/promises";
import { join } from "node:path";
import type { StreamId } from "@boros/kernel";
import { exportOf, indexBesideExport } from "../reading/export.ts";
import { draftBesidePatch, patchBeside } from "../reading/patch.ts";
import { git, gitOutput } from "../shared/git.ts";
import { removeFolder } from "../shared/remove.ts";
import type { Retries } from "../trunk/rebase.ts";
import {
  LOCK_SUFFIX,
  locksOnNamesOfStream,
  makeWorkspaceReady,
  type Readied,
  removeLocks,
} from "./at-work.ts";
import { registrationsOfWorkspace } from "./registrations.ts";
import { namesKeptOfStream } from "./stream-names.ts";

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

function filesHalfWrittenBeside({ exported, patch }: Leftovers): string[] {
  const index = indexBesideExport(exported);
  return [index, `${index}${LOCK_SUFFIX}`, draftBesidePatch(patch)];
}

export async function release(repository: string, left: Leftovers): Promise<void> {
  const registrations = await registrationsOfWorkspace(repository, left.workspace);
  await removeFolder(left.workspace);
  await removeFolder(left.exported);
  for (const file of [left.patch, ...filesHalfWrittenBeside(left)]) await rm(file, { force: true });
  // why: a prune would also forget the workspace of another stream whose run removed its link; held by "leaves the workspace of another stream whose run removed the file that ties it to the repository"
  for (const registration of registrations) await removeFolder(registration);
  for (const name of namesKeptOfStream(left.branch)) await git(repository, ["update-ref", "-d", name]);
}

async function endWorkLeftOnStream(
  repository: string,
  { workspace, branch }: Leftovers,
  readied: Readied,
  waits: Retries,
): Promise<void> {
  const registrations = await registrationsOfWorkspace(repository, workspace);
  if (registrations.length === 0) await removeLocks(locksOnNamesOfStream(repository, branch));
  for (const gitDir of registrations) {
    await makeWorkspaceReady({ repository, gitDir, branch }, readied, waits);
    readied.forget(gitDir);
  }
}

export async function discardStream(
  repository: string,
  left: Leftovers,
  readied: Readied,
  waits: Retries,
): Promise<void> {
  await endWorkLeftOnStream(repository, left, readied, waits);
  await release(repository, left);
  const asked = ["for-each-ref", "--format=%(refname)", ...namesKeptOfStream(left.branch)];
  const kept = await gitOutput(repository, asked);
  if (kept === "") return;
  throw new Error(
    `The repository ${repository} still keeps ${kept.split("\n").join(", ")} of a stream that was discarded: another git may hold its names. Give the order again.`,
  );
}
