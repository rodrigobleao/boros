import type { ProjectConfig, Workspaces } from "@boros/application";
import { type CommitId, CommitIdSchema, type EffectId, type StreamId } from "@boros/kernel";
import { branchRef } from "../shared/git.ts";
import { isCandidatePutOnTrunk, makeCommitWithDatesOf } from "./on-trunk.ts";
import { listBranchOfRemote, type Remote, remoteOf, replace } from "./remote.ts";
import { makeErrorOfFailedRemoteCall } from "./silence-of-remote.ts";

/** Under this name the remote holds what each stream offers to the checks there. It is no part of any trunk. */
const OFFERED_PREFIX = "boros/checks/";

// why: a name that a stream may have would take the place of what that stream offers; held by "is on a branch that no stream can have"
const OFFERED_TRUNK_BRANCH = `${OFFERED_PREFIX}+trunk`;

/** The branch of the remote that holds what a stream offers to its checks. */
export function offeredBranch(stream: StreamId): string {
  return `${OFFERED_PREFIX}${stream}`;
}

async function readCommitOfBranchForChecks(
  repository: string,
  branchForChecks: Remote,
  whatFailed: string,
): Promise<string | undefined> {
  const listed = await listBranchOfRemote(repository, branchForChecks);
  if (!listed.ok) throw makeErrorOfFailedRemoteCall(whatFailed, listed);
  const nameOfBranch = `\t${branchRef(branchForChecks.branch)}`;
  const line = listed.output.split("\n").find((each) => each.endsWith(nameOfBranch));
  return line?.slice(0, -nameOfBranch.length);
}

async function sendToChecks(
  project: ProjectConfig,
  commit: CommitId,
  { branch, by }: { readonly branch: string; readonly by: string },
): Promise<void> {
  const remote = remoteOf(project);
  if (!remote) throw new Error(`The project ${project.id} has no remote to offer the work of ${by} to.`);
  const branchForChecks = { ...remote, branch };
  const whatFailed = `The remote did not take what ${by} offers to its checks.`;
  const held = await readCommitOfBranchForChecks(project.repository, branchForChecks, whatFailed);
  // why: a push may be taken while its answer is lost, and the same commit sent again would ask for a second round; held by "is not sent again when the remote took it and its answer was lost, for %s"
  if (held === commit) return;
  const sent = await replace(project.repository, commit, branchForChecks);
  if (!sent.ok) throw makeErrorOfFailedRemoteCall(whatFailed, sent);
}

/**
 * Takes a candidate of a stream to the remote, on the branch of the stream for checks. That branch
 * is boros's own there and holds one offer at a time: each new one takes the place of the one
 * before, whatever it was.
 */
function offerTo(project: ProjectConfig, stream: StreamId, commit: CommitId): Promise<void> {
  return sendToChecks(project, commit, { branch: offeredBranch(stream), by: stream });
}

async function findRoundOfCandidateAtRemote(
  project: ProjectConfig,
  stream: StreamId,
  candidate: CommitId,
): Promise<CommitId | undefined> {
  const remote = remoteOf(project);
  if (!remote) return undefined;
  const branchForChecks = { ...remote, branch: offeredBranch(stream) };
  const whatFailed = `The commit that the remote holds for the checks of ${stream} could not be read.`;
  const held = await readCommitOfBranchForChecks(project.repository, branchForChecks, whatFailed);
  if (held === undefined) return undefined;
  const isRound = held === candidate || (await isCandidatePutOnTrunk(project, candidate, held));
  return isRound ? CommitIdSchema.parse(held) : undefined;
}

async function offerTrunkAnew(project: ProjectConfig, trunk: CommitId, round: EffectId): Promise<CommitId> {
  const message = `The trunk at ${trunk}, asked by itself as ${round}`;
  const files = { tree: `${trunk}^{tree}`, onto: trunk, message };
  const commit = await makeCommitWithDatesOf(project.repository, trunk, files);
  await sendToChecks(project, commit, { branch: OFFERED_TRUNK_BRANCH, by: `the trunk at ${trunk}` });
  return commit;
}

export function answerOffersAtRemote(
  makeRepositoryReady: (project: ProjectConfig) => Promise<void>,
): Pick<Workspaces, "offer" | "offerTrunk" | "findOfferedRound"> {
  return {
    offer: (project, stream, candidate) =>
      makeRepositoryReady(project).then(() => offerTo(project, stream, candidate)),
    offerTrunk: (project, trunk, round) =>
      makeRepositoryReady(project).then(() => offerTrunkAnew(project, trunk, round)),
    findOfferedRound: (project, stream, candidate) =>
      makeRepositoryReady(project).then(() => findRoundOfCandidateAtRemote(project, stream, candidate)),
  };
}
