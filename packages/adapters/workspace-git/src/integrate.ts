import type { CommitId, IntegrationOutcome, StreamId } from "@boros/kernel";
import { branchHead, isAncestor } from "./checkout.ts";
import { type Bound, branchRef, git, gitOutput } from "./git.ts";
import { offeredBranch } from "./offer.ts";
import { backOnBranch, mustBeOnBranch, type Retries, rebaseOn } from "./rebase.ts";
import { type Leftovers, release } from "./release.ts";
import { followRemote, publish, type Remote, withdraw } from "./remote.ts";
import { keptOf } from "./replant.ts";
import { sealedNothing } from "./seal.ts";

/** What taking a stream to the trunk needs to know. */
export type Integration = {
  readonly repository: string;
  readonly trunk: string;
  readonly stream: StreamId;
  /** The checkout of the stream. Nothing, once the stream gave its workspace back. */
  readonly checkout: Bound | undefined;
  readonly leftovers: Leftovers;
  readonly retries: Retries;
  /** Where the project is kept besides this repository, when it is, and how reading it is tried again. */
  readonly remote: Remote | undefined;
  readonly remoteRetries: Retries;
};

/** A stream that is in the trunk gives back what it worked in, and the answer is that it merged. */
async function inTheTrunk(at: Integration, commit: CommitId): Promise<IntegrationOutcome> {
  await release(at.repository, at.leftovers);
  // What the stream offered to the checks at the remote goes too. It may never have offered anything.
  // unobservable: types: only the types need it, since nothing waits for the answer of a remote that is not there
  if (at.remote) await withdraw(at.repository, { ...at.remote, branch: offeredBranch(at.stream) });
  return { kind: "merged", commit };
}

/**
 * Moves the trunk from where it was read to a commit that grew from there, and answers whether it
 * did. Without a remote, it does not when someone else moved the trunk first.
 *
 * With a remote, the branch there takes the commit first and the trunk of boros follows, so the
 * trunk of boros never holds what the remote does not. When the remote does not take it, reading
 * its branch again tells why. Someone put work there first: the trunk of boros has moved to it,
 * and the answer is no. Or the branch is where it was, and the remote refuses the commit for a
 * reason of its own, which waiting does not change: that is an error, with what git said.
 */
async function advance(at: Integration, head: CommitId, trunk: string): Promise<boolean> {
  const { repository, remote } = at;
  const trunkRef = branchRef(at.trunk);
  // Moves the trunk only if it is still where it was read. Otherwise someone else got in first.
  // unobservable: fence: only another process moves the trunk between the reading and this line
  if (!remote) return (await git(repository, ["update-ref", trunkRef, head, trunk])).ok;
  const sent = await publish(repository, head, remote);
  if (!sent.ok) {
    await followRemote(repository, at.trunk, remote, at.remoteRetries);
    if ((await gitOutput(repository, ["rev-parse", trunkRef])) !== trunk) return false;
    throw new Error(
      `The remote did not take the commit of the stream ${at.stream}. Git said: ${sent.output}`,
    );
  }
  await gitOutput(repository, ["update-ref", trunkRef, head]);
  return true;
}

/**
 * Fails for a stream that was put on top of the trunk again and sealed nothing since. Its work was
 * then only in its folder, with the commits it had kept aside, and none of it is in a commit of its
 * branch: the branch is at the trunk. Said to be in the trunk, it would give back what it worked in,
 * and the kept commits with it. So the order fails instead, and everything stays for someone to see.
 */
async function mustHoldItsWork(at: Integration, head: CommitId): Promise<void> {
  const { repository, stream } = at;
  const kept = keptOf(at.leftovers.branch);
  const aside = await git(repository, ["rev-parse", kept]);
  if (aside.ok && (await sealedNothing(repository, at.leftovers.branch, head))) {
    throw new Error(
      `The stream ${stream} was put on top of the trunk again and sealed nothing: its work is in no commit of its branch, and is kept under ${kept}.`,
    );
  }
}

/**
 * The answer for a stream whose branch is not at the commit that passed the gates: where it is now,
 * for the gates to judge it there. They read the folder, so it is made sure first that the folder
 * holds that commit and nothing else. When it does not, the order fails, and nothing is judged.
 */
async function backToTheGates(at: Integration, checkout: Bound): Promise<IntegrationOutcome> {
  await mustBeOnBranch(checkout, at.leftovers.branch);
  return { kind: "rebased", head: await branchHead(at.repository, at.leftovers.branch) };
}

/**
 * Takes the verified commit of a stream to the trunk, or says why it is not there yet. The trunk
 * moves only forward, to a commit that passed the gates, and only if nobody moved it in the
 * meantime. A stream that the trunk left behind is put on top of it and goes back to the gates.
 * The trunk of a project with a remote moves there first, and the remote says when it is behind.
 *
 * The order may be given twice. Given again after the stream got in, it finds the commit in the
 * trunk and no workspace, since the workspace is given back then. With no workspace and the commit
 * not in the trunk, the workspace was lost, and there is nothing to take there.
 */
export async function integrateStream(at: Integration, verified: CommitId): Promise<IntegrationOutcome> {
  const { repository, checkout } = at;
  // The remote is read before the stream is judged against the trunk: what the owner or another
  // boros put there is then where a stream that was left behind goes, in one move and not two.
  if (at.remote) await followRemote(repository, at.trunk, at.remote, at.remoteRetries);
  const trunk = await gitOutput(repository, ["rev-parse", branchRef(at.trunk)]);
  if (!checkout) {
    if (await isAncestor(repository, verified, trunk)) return inTheTrunk(at, verified);
    throw new Error(`The workspace of the stream ${at.stream} is missing.`);
  }
  // The folder is made right before anything reads or writes it. Nothing is decided by where it is:
  // a git that a dead boros left running may move it at any moment, and never the branch.
  await backOnBranch(checkout, at.leftovers.branch);
  const head = await branchHead(repository, at.leftovers.branch);
  if (await isAncestor(repository, head, trunk)) {
    await mustHoldItsWork(at, head);
    return inTheTrunk(at, head);
  }
  // The branch moved after it was verified, as when a process died right after a rebase.
  // What is there now did not pass the gates, so it goes back to them instead of into the trunk.
  if (head !== verified) return backToTheGates(at, checkout);
  if ((await isAncestor(repository, trunk, head)) && (await advance(at, head, trunk))) {
    return inTheTrunk(at, head);
  }
  const outcome = await rebaseOn(checkout, at.leftovers.branch, branchRef(at.trunk), at.retries);
  return outcome === "conflict" ? { kind: "conflict" } : backToTheGates(at, checkout);
}
