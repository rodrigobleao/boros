import type { CommitId, IntegrationOutcome, StreamId } from "@boros/kernel";
import { headOf, isAncestor } from "./checkout.ts";
import { type Bound, git, gitOutput } from "./git.ts";
import { backOnBranch, type Retries, rebaseOn } from "./rebase.ts";
import { type Leftovers, release } from "./release.ts";

/** What taking a stream to the trunk needs to know. */
export type Integration = {
  readonly repository: string;
  readonly trunk: string;
  readonly stream: StreamId;
  /** The checkout of the stream. Nothing, once the stream gave its workspace back. */
  readonly checkout: Bound | undefined;
  readonly leftovers: Leftovers;
  readonly retries: Retries;
};

/** A stream that is in the trunk gives back what it worked in, and the answer is that it merged. */
async function inTheTrunk(at: Integration, commit: CommitId): Promise<IntegrationOutcome> {
  await release(at.repository, at.leftovers);
  return { kind: "merged", commit };
}

/**
 * Takes the verified commit of a stream to the trunk, or says why it is not there yet. The trunk
 * moves only forward, to a commit that passed the gates, and only if nobody moved it in the
 * meantime. A stream that the trunk left behind is put on top of it and goes back to the gates.
 *
 * The order may be given twice. Given again after the stream got in, it finds the commit in the
 * trunk and no workspace, since the workspace is given back then. With no workspace and the commit
 * not in the trunk, the workspace was lost, and there is nothing to take there.
 */
export async function integrateStream(at: Integration, verified: CommitId): Promise<IntegrationOutcome> {
  const { repository, checkout } = at;
  const trunkRef = `refs/heads/${at.trunk}`;
  const trunk = await gitOutput(repository, ["rev-parse", trunkRef]);
  if (!checkout) {
    if (await isAncestor(repository, verified, trunk)) return inTheTrunk(at, verified);
    throw new Error(`The workspace of the stream ${at.stream} is missing.`);
  }
  // A rebase that a dead process left half done, or done and off its branch, would make every
  // later step fail or speak of a commit that the branch does not have.
  await backOnBranch(checkout, at.leftovers.branch);
  const head = await headOf(checkout);
  if (await isAncestor(repository, head, trunk)) return inTheTrunk(at, head);
  // The branch moved after it was verified, as when a process died right after a rebase.
  // What is there now did not pass the gates, so it goes back to them instead of into the trunk.
  if (head !== verified) return { kind: "rebased", head };
  if (await isAncestor(repository, trunk, head)) {
    // Moves the trunk only if it is still where it was read. Otherwise someone else got in first.
    const advanced = await git(repository, ["update-ref", trunkRef, head, trunk]);
    if (advanced.ok) return inTheTrunk(at, head);
  }
  const outcome = await rebaseOn(checkout, at.leftovers.branch, at.trunk, at.retries);
  return outcome === "conflict" ? { kind: "conflict" } : { kind: "rebased", head: await headOf(checkout) };
}
