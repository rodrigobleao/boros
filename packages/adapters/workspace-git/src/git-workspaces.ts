import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { ProjectConfig, WorkspaceRef, Workspaces } from "@boros/application";
import type { CommitId, EffectId, StreamId } from "@boros/kernel";
import { candidateOf, keptCandidateOf, renewedOf } from "./candidate/candidate.ts";
import { branchHead, checkoutAt, commitWhereCheckoutLeftTrunk, restoreLink } from "./candidate/checkout.ts";
import { bringBack, isShelved, shelve } from "./candidate/shelf.ts";
import { bindIntegration, integrateStream, type MoveOfStream, putStreamOnTopOfTrunk } from "./integrate.ts";
import { compareWithApprovedCommit } from "./reading/approved-change.ts";
import { changeSince } from "./reading/changes.ts";
import { exportOf, exportTree } from "./reading/export.ts";
import { listFilesChangedSince } from "./reading/files-changed.ts";
import { forgetMarked, marksLeftIn } from "./reading/marks.ts";
import { isTreeOfPassedFiles, keepPassedFiles } from "./reading/passed-files.ts";
import { addedLinesOf, patchBeside, writePatch } from "./reading/patch.ts";
import { keepReviewedCommit } from "./reading/reviewed.ts";
import { trackedFiles } from "./reading/tracked.ts";
import { baseOfStepCommit, isSealed, sealOn, settled } from "./seal/seal.ts";
import { messageOf, trailerOf } from "./seal/seal-message.ts";
import { listPathsChangedBySeal } from "./seal/step-paths.ts";
import { findStepsBehindLines } from "./seal/steps-of-lines.ts";
import { type Bound, branchRef, git, gitOutput, inside, outputInside, trunkOf } from "./shared/git.ts";
import { removeFolder } from "./shared/remove.ts";
import { queueOperationsByRepository } from "./shared/repository-turns.ts";
import { listPathsOfLastChanges } from "./trunk/last-changes.ts";
import { offerTo, offerTrunkAnew } from "./trunk/offer.ts";
import { onTrunkOf } from "./trunk/on-trunk.ts";
import { REBASE_RETRIES, type Retries } from "./trunk/rebase.ts";
import { followRemoteOfProject, REMOTE_RETRIES, type RemoteReading, remoteOf } from "./trunk/remote.ts";
import { replantedWhole, replantOn } from "./trunk/replant.ts";
import { findCommitInHistory, listPathsChangedInHistory } from "./trunk/trunk-history.ts";
import { readTrunkFile, readTrunkHead } from "./trunk/trunk-reading.ts";
import type { OtherBoros } from "./workspaces/at-work.ts";
import { ENDING_WAITS, makeRepositoryReady, makeWorkspaceReady, Readied } from "./workspaces/at-work.ts";
import { discardStream, leftoversOf } from "./workspaces/release.ts";

/** Every stream works on its own branch, under this prefix. */
const BRANCH_PREFIX = "boros/";

/**
 * Workspaces as git worktrees of the bare repository that boros owns for the project. The trunk is
 * never checked out anywhere: it advances by moving its reference, and only if nobody moved it in
 * the meantime. Every operation may be repeated after a crash and leaves the same result.
 *
 * A project that is kept somewhere else has its trunk there, and the one here follows it: it is
 * read before a stream starts and before one enters, and a stream enters there first.
 */
export class GitWorkspaces implements Workspaces {
  private readonly workspacesDir: string;
  private readonly retries: Retries;
  private readonly remoteReading: RemoteReading;
  private readonly endingWaits: Retries;
  /** The repositories and the workspaces that this boros already made ready. */
  private readonly readied = new Readied();
  private readonly otherBoros: OtherBoros | undefined;
  private readonly inTurn = queueOperationsByRepository();

  /**
   * `workspacesDir` is the folder that holds one workspace per stream. `retries` says how a rebase
   * that git could not carry out is tried again, `remoteRetries` how a remote that did not answer
   * is asked again, and `endingWaits` how long a git that an earlier boros left is waited for.
   */
  constructor(
    workspacesDir: string,
    retries: Retries = REBASE_RETRIES,
    remoteRetries: Retries = REMOTE_RETRIES,
    endingWaits: Retries = ENDING_WAITS,
    troubles?: RemoteReading["troubles"],
    otherBoros?: OtherBoros,
  ) {
    this.workspacesDir = resolve(workspacesDir);
    this.retries = retries;
    this.remoteReading = { retries: remoteRetries, troubles };
    this.endingWaits = endingWaits;
    this.otherBoros = otherBoros;
  }

  private pathOf(stream: StreamId): string {
    return join(this.workspacesDir, stream);
  }

  private repositoryReady(project: ProjectConfig): Promise<void> {
    const makeReady = () => makeRepositoryReady(project, this.otherBoros, this.endingWaits);
    return this.readied.once(project.repository, () => this.inTurn(project.repository, makeReady));
  }

  private async workspaceReady(project: ProjectConfig, stream: StreamId, { gitDir }: Bound): Promise<void> {
    await this.repositoryReady(project);
    const place = { repository: project.repository, gitDir, branch: `${BRANCH_PREFIX}${stream}` };
    await makeWorkspaceReady(place, this.readied, this.endingWaits);
  }

  private async create(project: ProjectConfig, stream: StreamId, path: string): Promise<Bound> {
    await removeFolder(path);
    await mkdir(this.workspacesDir, { recursive: true });
    await git(project.repository, ["worktree", "prune"]);
    const branch = `${BRANCH_PREFIX}${stream}`;
    const hasBranch = (await git(project.repository, ["rev-parse", branchRef(branch)])).ok;
    // A stream that starts now starts from what the remote holds now.
    const remote = hasBranch ? undefined : remoteOf(project);
    if (remote) await followRemoteOfProject(project, remote, this.remoteReading);
    const add = hasBranch
      ? ["worktree", "add", "--quiet", path, branch]
      : ["worktree", "add", "-b", branch, path, trunkOf(project)];
    await gitOutput(project.repository, add);
    const created = await checkoutAt(project.repository, path);
    if (!created) throw new Error(`The workspace of the stream ${stream} could not be created at ${path}.`);
    // Its data is new, also when a stream of that name had a workspace before.
    this.readied.forget(created.gitDir);
    return created;
  }

  /**
   * The checkout of a stream as the repository knows it, where nothing of an earlier boros is at
   * work. A stream that was shelved gets its folder back first, in the place of what is left of it.
   * Every order that needs the folder asks here, so none of them meets a shelf.
   */
  private async found(project: ProjectConfig, stream: StreamId): Promise<Bound | undefined> {
    await this.repositoryReady(project);
    const shelf = { repository: project.repository, branch: `${BRANCH_PREFIX}${stream}` };
    const left = await checkoutAt(project.repository, this.pathOf(stream));
    if (left) await this.workspaceReady(project, stream, left);
    if (!(await isShelved(shelf))) return left;
    const remake = () => this.create(project, stream, this.pathOf(stream));
    await this.inTurn(project.repository, () => bringBack(shelf, remake));
    return checkoutAt(project.repository, this.pathOf(stream));
  }

  /** The workspace of a stream as an existing checkout, where nothing of an earlier boros is at work. */
  private async existing(project: ProjectConfig, stream: StreamId): Promise<Bound> {
    const checkout = await this.found(project, stream);
    if (!checkout) throw new Error(`The workspace of the stream ${stream} is missing.`);
    await this.workspaceReady(project, stream, checkout);
    return checkout;
  }

  /** The workspace of a stream, created if it is missing, ready for a run to work in it. */
  private async opened(project: ProjectConfig, stream: StreamId): Promise<Bound> {
    const path = this.pathOf(stream);
    const checkout =
      (await this.found(project, stream)) ??
      (await this.inTurn(project.repository, () => this.create(project, stream, path)));
    await this.workspaceReady(project, stream, checkout);
    await restoreLink(checkout);
    // A rebase that an older boros left half done. Nothing to abort is the usual case.
    await inside(checkout, ["rebase", "--abort"]);
    return checkout;
  }

  async prepare(project: ProjectConfig, stream: StreamId): Promise<WorkspaceRef> {
    const checkout = await this.opened(project, stream);
    await outputInside(checkout, ["reset", "--hard", "--quiet", "HEAD"]);
    // Twice forced: a repository that a run created inside the workspace goes too.
    await outputInside(checkout, ["clean", "-ffd", "--quiet"]);
    // The first run of a step opens here: what a replanting of the step before left marked is over.
    await forgetMarked(checkout);
    return { stream, path: checkout.workTree };
  }

  async clearAndKeepReviewed(project: ProjectConfig, stream: StreamId, reviewed: CommitId): Promise<void> {
    await this.prepare(project, stream);
    await keepReviewedCommit(project.repository, reviewed);
  }

  async reopen(project: ProjectConfig, stream: StreamId): Promise<WorkspaceRef> {
    const checkout = await this.opened(project, stream);
    // Nothing is discarded, but a replanting that did not end is no work of a run: it is done again.
    await replantedWhole(checkout, project, `${BRANCH_PREFIX}${stream}`, trunkOf(project));
    return { stream, path: checkout.workTree };
  }

  async replant(project: ProjectConfig, stream: StreamId): Promise<WorkspaceRef> {
    const checkout = await this.opened(project, stream);
    await replantOn(checkout, project, `${BRANCH_PREFIX}${stream}`, trunkOf(project));
    return { stream, path: checkout.workTree };
  }

  /** It reads only, so it waits for no turn. */
  marksLeft: Workspaces["marksLeft"] = async (project, stream) =>
    marksLeftIn(await this.existing(project, stream));

  async locate(project: ProjectConfig, stream: StreamId): Promise<WorkspaceRef> {
    return { stream, path: (await this.existing(project, stream)).workTree };
  }

  async trunkCommitUnder(project: ProjectConfig, stream: StreamId, candidate?: CommitId): Promise<CommitId> {
    return commitWhereCheckoutLeftTrunk(await this.existing(project, stream), trunkOf(project), candidate);
  }

  streamHead: Workspaces["streamHead"] = (project, stream) =>
    this.repositoryReady(project).then(() => branchHead(project.repository, `${BRANCH_PREFIX}${stream}`));

  seal: Workspaces["seal"] = async (project, stream, label) => {
    const checkout = await this.existing(project, stream);
    const branch = `${BRANCH_PREFIX}${stream}`;
    const trailer = trailerOf(stream, label);
    // The boros that sealed it may have died right after, before it left the workspace as a seal does.
    const done = await isSealed(checkout, project.repository, branch, trailer);
    if (done) return settled(checkout, project.repository, branch);
    // A step ends in one commit, which boros makes, where the step began: a commit that the run made
    // by itself is folded in, and so is the commit of this same step from before a review.
    const base = await baseOfStepCommit(checkout, trunkOf(project), stream, label.step);
    return sealOn(checkout, project.repository, { branch, base, message: messageOf(label, trailer) });
  };

  async candidate(project: ProjectConfig, stream: StreamId, round: EffectId) {
    const checkout = await this.existing(project, stream);
    const commit = await candidateOf(checkout, project.repository, `${BRANCH_PREFIX}${stream}`, round);
    const patch = patchBeside(exportOf(this.workspacesDir, stream));
    await writePatch(checkout, commit, trunkOf(project), patch);
    return { commit, patch };
  }

  keptCandidate: Workspaces["keptCandidate"] = async (project, stream) =>
    keptCandidateOf(await this.existing(project, stream), `${BRANCH_PREFIX}${stream}`);

  async renewCandidate(project: ProjectConfig, stream: StreamId, round: EffectId): Promise<CommitId> {
    const checkout = await this.existing(project, stream);
    return renewedOf(checkout, project.repository, `${BRANCH_PREFIX}${stream}`, round);
  }

  added: Workspaces["added"] = async (project, stream, candidate) =>
    addedLinesOf(await this.existing(project, stream), candidate, trunkOf(project));

  async export(project: ProjectConfig, stream: StreamId, candidate: CommitId): Promise<string> {
    const into = exportOf(this.workspacesDir, stream);
    await exportTree(await this.existing(project, stream), candidate, into);
    return into;
  }

  /** Reading the remote may move the trunk, so it waits for its turn. */
  async onTrunk(project: ProjectConfig, _stream: StreamId, candidate: CommitId): Promise<CommitId> {
    await this.repositoryReady(project);
    return this.inTurn(project.repository, () => onTrunkOf(project, candidate, this.remoteReading));
  }

  hasFilesPassedByRemoteChecks: Workspaces["hasFilesPassedByRemoteChecks"] = (project, stream, commit) =>
    this.repositoryReady(project).then(() =>
      isTreeOfPassedFiles(project.repository, `${BRANCH_PREFIX}${stream}`, commit),
    );
  keepFilesPassedByRemoteChecks: Workspaces["keepFilesPassedByRemoteChecks"] = (project, stream, commit) =>
    this.repositoryReady(project).then(() =>
      keepPassedFiles(project.repository, `${BRANCH_PREFIX}${stream}`, commit),
    );
  trunkHead: Workspaces["trunkHead"] = async (project) => {
    await this.repositoryReady(project);
    return this.inTurn(project.repository, () => readTrunkHead(project, this.remoteReading));
  };
  trunkFile: Workspaces["trunkFile"] = (project, path, commit) =>
    this.repositoryReady(project).then(() => readTrunkFile(project, path, commit));
  findCommitOnTrunk: Workspaces["findCommitOnTrunk"] = (project, named, trunk) =>
    this.repositoryReady(project).then(() => findCommitInHistory(project, named, trunk));
  listPathsChangedOnTrunk: Workspaces["listPathsChangedOnTrunk"] = (project, since, trunk) =>
    this.repositoryReady(project).then(() => listPathsChangedInHistory(project, since, trunk));
  compareWithApprovedChange: Workspaces["compareWithApprovedChange"] = (project, commits) =>
    this.repositoryReady(project).then(() => compareWithApprovedCommit(project, commits));
  filesChangedSince: Workspaces["filesChangedSince"] = (project, commits) =>
    this.repositoryReady(project).then(() => listFilesChangedSince(project.repository, commits));
  listPathsOfLastChangesOnTrunk: Workspaces["listPathsOfLastChangesOnTrunk"] = (project, mostChanges) =>
    this.repositoryReady(project).then(() => listPathsOfLastChanges(project, mostChanges));
  offer: Workspaces["offer"] = (project, stream, candidate) =>
    this.repositoryReady(project).then(() => offerTo(project, stream, candidate));

  offerTrunk: Workspaces["offerTrunk"] = (project, trunk, round) =>
    this.repositoryReady(project).then(() => offerTrunkAnew(project, trunk, round));

  /**
   * The files that git tracks in the workspace of a stream, as paths from its top. It is not a
   * question of the port: whatever makes the map of a project asks it, through the entry point.
   * It reads only, so it waits for no turn.
   */
  async tracked(project: ProjectConfig, stream: StreamId): Promise<string[]> {
    return trackedFiles(await this.existing(project, stream));
  }

  changes: Workspaces["changes"] = (project, _stream, head) =>
    this.repositoryReady(project).then(() => changeSince(project.repository, trunkOf(project), head));

  async pathsChangedBySeal(project: ProjectConfig, stream: StreamId, ask: number): Promise<string[]> {
    const from = { repository: project.repository, trunk: trunkOf(project) };
    return listPathsChangedBySeal(await this.existing(project, stream), from, stream, ask);
  }

  stepsThatWroteLines: Workspaces["stepsThatWroteLines"] = async (project, stream, judged, lines) => {
    await this.repositoryReady(project);
    return findStepsBehindLines({ project, branch: `${BRANCH_PREFIX}${stream}`, stream }, judged, lines);
  };

  private async moveInTurn<Outcome>(project: ProjectConfig, stream: StreamId, move: MoveOfStream<Outcome>) {
    // Before its turn: making the repository ready, and bringing a folder back, take turns of their own.
    await this.found(project, stream);
    return this.inTurn(project.repository, async () => {
      const checkout = await checkoutAt(project.repository, this.pathOf(stream));
      const leftovers = leftoversOf(this.workspacesDir, stream, `${BRANCH_PREFIX}${stream}`);
      const { retries, remoteReading } = this;
      return move(bindIntegration({ project, stream, checkout, leftovers, retries, remoteReading }));
    });
  }

  integrate: Workspaces["integrate"] = (project, stream, verified) =>
    this.moveInTurn(project, stream, (integration) => integrateStream(integration, verified));
  putOnTopOfTrunk: Workspaces["putOnTopOfTrunk"] = (project, stream, verified) =>
    this.moveInTurn(project, stream, (integration) => putStreamOnTopOfTrunk(integration, verified));

  async shelve(project: ProjectConfig, stream: StreamId): Promise<void> {
    await this.repositoryReady(project);
    const checkout = await checkoutAt(project.repository, this.pathOf(stream));
    if (checkout) await this.workspaceReady(project, stream, checkout);
    const shelf = { repository: project.repository, branch: `${BRANCH_PREFIX}${stream}` };
    await this.inTurn(project.repository, () => shelve(shelf, checkout));
  }

  discard: Workspaces["discard"] = async (project, stream) => {
    await this.repositoryReady(project);
    const left = leftoversOf(this.workspacesDir, stream, `${BRANCH_PREFIX}${stream}`);
    const discardInTurn = () => discardStream(project.repository, left, this.readied, this.endingWaits);
    await this.inTurn(project.repository, discardInTurn);
  };
}
