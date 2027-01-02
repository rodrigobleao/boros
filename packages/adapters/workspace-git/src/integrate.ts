import type {
  PlaceForStream,
  ProjectConfig,
  PutOnTrunkOutcome,
  RebasedStream,
  RoundOwed,
  Workspaces,
} from "@boros/application";
import type { CommitId, IntegrationOutcome, StreamId } from "@boros/kernel";
import { branchHead, isAncestor } from "./candidate/checkout.ts";
import { isTreeOfPassedFiles } from "./reading/passed-files.ts";
import { sealedNothing } from "./seal/seal.ts";
import { askGitAndRefuseCutAnswer, type Bound, branchRef, gitOutput } from "./shared/git.ts";
import {
  answerBatchNotTaken,
  type EntryOfBatchOutcome,
  judgeBatchAgainstTrunk,
} from "./trunk/entry-of-batch.ts";
import { offeredBranch } from "./trunk/offer.ts";
import {
  putOwnCommitsOnPlace,
  type StreamToMove,
  takeStreamBackToOwnCommits,
} from "./trunk/put-own-commits.ts";
import {
  answerClash,
  backOnBranch,
  type ClashWithTrunk,
  findTrunkCommitUnderOwnRebase,
  mustBeOnBranch,
  type Retries,
  rebaseOn,
} from "./trunk/rebase.ts";
import {
  markRemoteBranchAt,
  pushToRemote,
  type Remote,
  type RemoteReading,
  remoteOf,
  withdraw,
} from "./trunk/remote.ts";
import { keptOf } from "./trunk/replant.ts";
import { followRemoteOfProject } from "./trunk/trunk-reading.ts";
import {
  readTrunksAndSendNothing,
  readTrunkUnderStreamAlone,
  refuseToTakeOtherStreamAlong,
  type TrunkUnderStream,
} from "./trunk/trunk-under-stream.ts";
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

type MoveInTurn = <Outcome>(
  project: ProjectConfig,
  stream: StreamId,
  move: MoveOfStream<Outcome>,
) => Promise<Outcome>;

type MovesOfStreams = Pick<
  Workspaces,
  "integrate" | "putOnTopOfTrunk" | "putOwnCommitsOnTopOf" | "takeBackToOwnCommits" | "moveTrunkToLastOfBatch"
>;

type InTrunk = Extract<PutOnTrunkOutcome, { readonly kind: "in_trunk" }>;

type StreamBesideTrunk = {
  readonly kind: "beside_trunk";
  readonly trunk: CommitId;
  readonly head: CommitId;
  readonly checkout: Bound;
};

type StandingAgainstTrunk =
  | { readonly kind: "on_top"; readonly under: TrunkUnderStream; readonly checkout: Bound }
  | { readonly kind: "left_behind"; readonly checkout: Bound }
  | RebasedStream
  | InTrunk;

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
  { trunk, onlyFrom }: TrunkUnderStream,
  roundOwed: Owed | undefined,
): Promise<boolean | Owed> {
  const { repository, remote } = integration;
  if (roundOwed && !(await isTreeOfPassedFiles(repository, integration.leftovers.branch, head)))
    return roundOwed;
  const trunkRef = branchRef(integration.trunk);
  // Moves the trunk only if it is still where it was read. Otherwise someone else got in first.
  if (!remote) return (await askGitAndRefuseCutAnswer(repository, ["update-ref", trunkRef, head, trunk])).ok;
  const sent = await pushToRemote(repository, head, remote, onlyFrom);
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
  const aside = await askGitAndRefuseCutAnswer(repository, ["rev-parse", kept]);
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
async function findStreamBesideTrunk(
  integration: Integration,
  verified: CommitId,
  trunk: CommitId,
): Promise<StreamBesideTrunk | InTrunk> {
  const { repository, checkout } = integration;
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
  return { kind: "beside_trunk", trunk, head, checkout };
}

async function judgeStreamAgainstTrunk(
  integration: Integration,
  verified: CommitId,
  leavesTrunkUnsent: boolean,
): Promise<StandingAgainstTrunk> {
  // why: what the owner or another boros put in the remote is then where a stream that was left behind goes, in one move and not two; held by "reads the remote before it is put on top of a trunk that left it behind, and so goes on what the remote holds"
  const under = await readTrunkUnderStreamAlone(integration, leavesTrunkUnsent);
  const standing = await findStreamBesideTrunk(integration, verified, under.trunk);
  if (standing.kind !== "beside_trunk") return standing;
  const { trunk, head, checkout } = standing;
  // The branch moved after it was verified, as when a process died right after a rebase.
  // What is there now did not pass the gates, so it goes back to them instead of into the trunk.
  if (head !== verified) return backToTheGates(integration, checkout, verified);
  if (await isAncestor(integration.repository, trunk, head)) return { kind: "on_top", under, checkout };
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
    (move) => refuseToTakeOtherStreamAlong(integration, move),
  );
  if (outcome.kind === "rebased") return backToTheGates(integration, checkout, verified);
  return answerClash(outcome.paths);
}

async function integrateStream<Owed extends RoundOwed = never>(
  integration: Integration,
  verified: CommitId,
  roundOwed?: Owed,
): Promise<IntegrationOutcome | Owed> {
  const standing = await judgeStreamAgainstTrunk(integration, verified, roundOwed !== undefined);
  if (standing.kind === "in_trunk") return inTheTrunk(integration, standing.commit);
  if (standing.kind === "rebased") return standing;
  if (standing.kind === "on_top") {
    const moved = await moveTrunkToVerified(integration, verified, standing.under, roundOwed);
    if (moved === true) return inTheTrunk(integration, verified);
    if (moved !== false) return moved;
  }
  return rebaseStreamOnTrunk(integration, standing.checkout, verified);
}

async function putStreamOnTopOfTrunk(
  integration: Integration,
  verified: CommitId,
): Promise<PutOnTrunkOutcome> {
  const standing = await judgeStreamAgainstTrunk(integration, verified, true);
  if (standing.kind === "on_top") return { kind: "on_top" };
  if (standing.kind === "left_behind") return rebaseStreamOnTrunk(integration, standing.checkout, verified);
  return standing;
}

function bindStreamToMove(integration: Integration, checkout: Bound, trunk: CommitId): StreamToMove {
  const { repository, retries, leftovers } = integration;
  return { repository, retries, branch: leftovers.branch, checkout, trunk };
}

async function putOwnCommitsOnTop(
  integration: Integration,
  verified: CommitId,
  place: PlaceForStream,
): Promise<PutOnTrunkOutcome> {
  const { here } = await readTrunksAndSendNothing(integration);
  const standing = await findStreamBesideTrunk(integration, verified, here);
  if (standing.kind !== "beside_trunk") return standing;
  const { checkout, trunk } = standing;
  const onto = place.kind === "trunk" ? trunk : place.commit;
  return putOwnCommitsOnPlace(bindStreamToMove(integration, checkout, trunk), { verified, place: onto });
}

async function takeStreamBack(integration: Integration): Promise<CommitId> {
  const { checkout, stream } = integration;
  if (!checkout) throw new Error(`The workspace of the stream ${stream} is missing.`);
  const { here } = await readTrunksAndSendNothing(integration);
  return takeStreamBackToOwnCommits(bindStreamToMove(integration, checkout, here));
}

async function moveTrunkToBatch(integration: Integration, verified: CommitId): Promise<EntryOfBatchOutcome> {
  const { repository, trunk, project } = integration;
  const { here: trunkRead } = await readTrunksAndSendNothing(integration);
  const under = { trunk: trunkRead, onlyFrom: undefined };
  const batch = { repository, trunk, trunkRead, branchOfLast: integration.leftovers.branch, verified };
  const standing = await judgeBatchAgainstTrunk(batch);
  if (standing.kind !== "on_top") return standing;
  const roundOwed: RoundOwed | undefined = project.checks && { kind: "round_owed" };
  const moved = await moveTrunkToVerified(integration, verified, under, roundOwed);
  if (moved === true) return { kind: "in_trunk", commit: verified };
  return moved === false ? answerBatchNotTaken(batch) : moved;
}

export function answerMovesInTurn(moveInTurn: MoveInTurn): MovesOfStreams {
  const enterTrunk: Workspaces["integrate"] = (project, stream, verified, roundOwed) =>
    moveInTurn(project, stream, (integration) => integrateStream(integration, verified, roundOwed));
  return {
    integrate: enterTrunk,
    putOnTopOfTrunk: (project, stream, verified) =>
      moveInTurn(project, stream, (integration) => putStreamOnTopOfTrunk(integration, verified)),
    putOwnCommitsOnTopOf: (project, stream, verified, place) =>
      moveInTurn(project, stream, (integration) => putOwnCommitsOnTop(integration, verified, place)),
    takeBackToOwnCommits: (project, stream) => moveInTurn(project, stream, takeStreamBack),
    moveTrunkToLastOfBatch: (project, last, verified) =>
      moveInTurn(project, last, (integration) => moveTrunkToBatch(integration, verified)),
  };
}
