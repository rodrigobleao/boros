import { rm } from "node:fs/promises";
import { join } from "node:path";
import { type CommitId, CommitIdSchema, type StreamId } from "@boros/kernel";
import { headOf } from "./checkout.ts";
import { INDEX_VARIABLE } from "./export.ts";
import { type Bound, gitOutput, outputInside } from "./git.ts";
import { type Remote, replace } from "./remote.ts";

/** Under this name the remote holds what each stream offers to the checks there. It is no part of any trunk. */
const OFFERED_PREFIX = "boros/checks/";

/** The index in which an offer is worked out, in the data that git keeps of the workspace: one for each stream. */
const INDEX_FILE = "offer.index";

/** The branch of the remote that holds what a stream offers to its checks. */
export function offeredBranch(stream: StreamId): string {
  return `${OFFERED_PREFIX}${stream}`;
}

/**
 * The commit that sealing the step would make of a workspace, made without touching the workspace,
 * its index or its branch: what the workspace holds now, on top of the last commit. It bears the
 * date of that last commit, so the same work is the same commit however often it is asked for. A
 * workspace with nothing loose offers its last commit as it is.
 */
async function candidate(checkout: Bound, stream: StreamId): Promise<CommitId> {
  const index = join(checkout.gitDir, INDEX_FILE);
  const own = { [INDEX_VARIABLE]: index };
  try {
    // It starts from the last commit, so a file that the project ignores and still tracks is there.
    await gitOutput(checkout.workTree, ["read-tree", "HEAD"], checkout, own);
    await gitOutput(checkout.workTree, ["add", "--all"], checkout, own);
    const tree = await gitOutput(checkout.workTree, ["write-tree"], checkout, own);
    const head = await headOf(checkout);
    if (tree === (await outputInside(checkout, ["rev-parse", "HEAD^{tree}"]))) return head;
    // unobservable: given the dates of every commit, git takes the first one, which is the last commit's
    const when = await outputInside(checkout, ["log", "-1", "--format=%cI"]);
    const dated = { GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when };
    const made = ["commit-tree", tree, "-p", head, "-m", `Offered to the checks: ${stream}`];
    return CommitIdSchema.parse(await gitOutput(checkout.workTree, made, checkout, dated));
  } finally {
    // unobservable: the file is there whenever git got as far as making it, and forcing only spares an error on top of the first
    await rm(index, { force: true });
  }
}

/**
 * Takes what sealing would commit of a workspace to the remote, on the branch of the stream for
 * checks, and answers the commit. That branch is boros's own there and holds one offer at a time:
 * each new one takes the place of the one before, whatever it was.
 */
export async function offerTo(
  checkout: Bound,
  repository: string,
  remote: Remote,
  stream: StreamId,
): Promise<CommitId> {
  const commit = await candidate(checkout, stream);
  const sent = await replace(repository, commit, { ...remote, branch: offeredBranch(stream) });
  if (sent.ok) return commit;
  throw new Error(`The remote did not take what ${stream} offers to its checks. Git said: ${sent.output}`);
}
