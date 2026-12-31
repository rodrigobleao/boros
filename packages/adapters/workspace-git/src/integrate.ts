import type {
  ClashWithTrunk,
  ProjectConfig,
  PutOnTrunkOutcome,
  RebasedStream,
  RoundOwed,
} from "@boros/application";
import {
  type CommitId,
  countAndNameClashingPaths,
  type IntegrationOutcome,
  type StreamId,
} from "@boros/kernel";
import { branchHead, isAncestor } from "./candidate/checkout.ts";
import { isTreeOfPassedFiles } from "./reading/passed-files.ts";
import { sealedNothing } from "./seal/seal.ts";
import { type Bound, branchRef, git, gitOutput } from "./shared/git.ts";
import { offeredBranch } from "./trunk/offer.ts";
import {
  backOnBranch,
  findTrunkCommitUnderOwnRebase,
  mustBeOnBranch,
  type Retries,
  rebaseOn,
} from "./trunk/rebase.ts";
import {
  followRemoteOfProject,
  markRemoteBranchAt,
  publish,
  type Remote,
  type RemoteReading,
  readRemoteAndSendNothing,
  remoteOf,
  withdraw,
} from "./trunk/remote.ts";
import { keptOf } from "./trunk/replant.ts";
import { type Leftovers, release } from "./workspaces/release.ts";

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
  readonly remoteReading: RemoteReading;
  readonly project: ProjectConfig;
};

export function bindIntegration(asked: Omit<Integration, "repository" | "trunk" | "remote">): Integration {
  const { repository, trunk } = asked.project;
  return { ...asked, repository, trunk, remote: remoteOf(asked.project) };
}

export type MoveOfStream<Outcome> = (integration: Integration) => Promise<Outcome>;

type StandingAgainstTrunk =
  | { readonly kind: "on_top"; readonly trunk: string; readonly checkout: Bound }
  | { readonly kind: "left_behind"; readonly checkout: Bound }
  | Extract<PutOnTrunkOutcome, { readonly kind: "rebased" | "in_trunk" }>;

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
 */
async function moveTrunkToVerified<Owed extends RoundOwed>(
  integration: Integration,
  head: CommitId,
  trunk: string,
  roundOwed: Owed | undefined,
): Promise<boolean | Owed> {
  const { repository, remote } = integration;
  if (roundOwed && !(await isTreeOfPassedFiles(repository, integration.leftovers.branch, head)))
    return roundOwed;
  const trunkRef = branchRef(integration.trunk);
  // Moves the trunk only if it is still where it was read. Otherwise someone else got in first.
  // unobservable: fence: only another process moves the trunk between the reading and this line
  if (!remote) return (await git(repository, ["update-ref", trunkRef, head, trunk])).ok;
  const sent = await publish(repository, head, remote);
  if (!sent.ok) {
    await followRemoteOfProject(integration.project, remote, integration.remoteReading);
    if ((await gitOutput(repository, ["rev-parse", trunkRef])) !== trunk) return false;
    throw new Error(
      `The remote did not take the commit of the stream ${integration.stream}. Git said: ${sent.output}`,
    );
  }
  // why: a trunk that moved before the mark would be sent again if the owner forced the commit out right then; held by "moves the mark of the remote before the trunk, so a boros that dies between follows a later moving back"
  await markRemoteBranchAt(repository, integration.trunk, head);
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
async function backToTheGates(
  integration: Integration,
  checkout: Bound,
  verified: CommitId,
): Promise<RebasedStream> {
  await mustBeOnBranch(checkout, integration.leftovers.branch);
  const head = await branchHead(integration.repository, integration.leftovers.branch);
  const onto = await findTrunkCommitUnderOwnRebase(checkout, {
    verified,
    head,
    trunk: branchRef(integration.trunk),
  });
  return { kind: "rebased", head, ...(onto === undefined ? {} : { onto }) };
}

/**
 * The order may be given twice. Given again after the stream got in, it finds the commit in the
 * trunk and no workspace, since the workspace is given back then. With no workspace and the commit
 * not in the trunk, the workspace was lost, and there is nothing to take there.
 */
async function judgeStreamAgainstTrunk(
  integration: Integration,
  verified: CommitId,
  readRemote: typeof followRemoteOfProject,
): Promise<StandingAgainstTrunk> {
  const { repository, checkout } = integration;
  // The remote is read before the stream is judged against the trunk: what the owner or another
  // boros put there is then where a stream that was left behind goes, in one move and not two.
  if (integration.remote)
    await readRemote(integration.project, integration.remote, integration.remoteReading);
  const trunk = await gitOutput(repository, ["rev-parse", branchRef(integration.trunk)]);
  if (!checkout) {
    if (await isAncestor(repository, verified, trunk)) return { kind: "in_trunk", commit: verified };
    throw new Error(`The workspace of the stream ${integration.stream} is missing.`);
  }
  // The folder is made right before anything reads or writes it. Nothing is decided by where it is:
  // a git that a dead boros left running may move it at any moment, and never the branch.
  await backOnBranch(checkout, integration.leftovers.branch);
  const head = await branchHead(repository, integration.leftovers.branch);
  if (await isAncestor(repository, head, trunk)) {
    await mustHoldItsWork(integration, head);
    return { kind: "in_trunk", commit: head };
  }
  // The branch moved after it was verified, as when a process died right after a rebase.
  // What is there now did not pass the gates, so it goes back to them instead of into the trunk.
  if (head !== verified) return backToTheGates(integration, checkout, verified);
  if (await isAncestor(repository, trunk, head)) return { kind: "on_top", trunk, checkout };
  return { kind: "left_behind", checkout };
}

async function rebaseStreamOnTrunk(
  integration: Integration,
  checkout: Bound,
  verified: CommitId,
): Promise<RebasedStream | ClashWithTrunk> {
  const outcome = await rebaseOn(
    checkout,
    integration.leftovers.branch,
    branchRef(integration.trunk),
    integration.retries,
  );
  if (outcome.kind === "rebased") return backToTheGates(integration, checkout, verified);
  const clashing = countAndNameClashingPaths(outcome.paths);
  return { kind: "conflict", ...(clashing === undefined ? {} : { clashing }) };
}

export async function integrateStream<Owed extends RoundOwed = never>(
  integration: Integration,
  verified: CommitId,
  roundOwed?: Owed,
): Promise<IntegrationOutcome | Owed> {
  const readRemote = roundOwed ? readRemoteAndSendNothing : followRemoteOfProject;
  const standing = await judgeStreamAgainstTrunk(integration, verified, readRemote);
  if (standing.kind === "in_trunk") return inTheTrunk(integration, standing.commit);
  if (standing.kind === "rebased") return standing;
  if (standing.kind === "on_top") {
    const moved = await moveTrunkToVerified(integration, verified, standing.trunk, roundOwed);
    if (moved === true) return inTheTrunk(integration, verified);
    if (moved !== false) return moved;
  }
  return rebaseStreamOnTrunk(integration, standing.checkout, verified);
}

export async function putStreamOnTopOfTrunk(
  integration: Integration,
  verified: CommitId,
): Promise<PutOnTrunkOutcome> {
  const standing = await judgeStreamAgainstTrunk(integration, verified, readRemoteAndSendNothing);
  if (standing.kind === "on_top") return { kind: "on_top" };
  if (standing.kind === "left_behind") return rebaseStreamOnTrunk(integration, standing.checkout, verified);
  return standing;
}
