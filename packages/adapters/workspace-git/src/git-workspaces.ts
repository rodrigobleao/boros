import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import type {
  Candidate,
  MarkLeft,
  ProjectConfig,
  SealLabel,
  WorkspaceRef,
  Workspaces,
} from "@boros/application";
import type { AddedLine, Change, CommitId, EffectId, IntegrationOutcome, StreamId } from "@boros/kernel";
import { ENDING_WAITS, madeReady, Readied, repositoryLocks, workspaceLocks } from "./at-work.ts";
import { candidateOf, keptCandidateOf, renewedOf } from "./candidate.ts";
import { changeSince } from "./changes.ts";
import { checkoutAt, restoreLink } from "./checkout.ts";
import { exportOf, exportTree } from "./export.ts";
import { type Bound, branchRef, git, gitOutput, inside, outputInside, trunkOf } from "./git.ts";
import { integrateStream } from "./integrate.ts";
import { forgetMarked, marksLeftIn } from "./marks.ts";
import { clearPlaceUnlessWorkspaceIsThere, type FoldersMovedAside } from "./moved-aside.ts";
import { offerTo } from "./offer.ts";
import { onTrunkOf } from "./on-trunk.ts";
import { addedLinesOf, patchBeside, writePatch } from "./patch.ts";
import { REBASE_RETRIES, type Retries } from "./rebase.ts";
import { followRemote, REMOTE_RETRIES, remoteOf } from "./remote.ts";
import { replantedWhole, replantOn } from "./replant.ts";
import { keepReviewedCommit } from "./reviewed.ts";
import { isSealed, sealOn, settled } from "./seal.ts";
import { messageOf, ownMark, trailerOf } from "./seal-message.ts";
import { bringBack, isShelved, shelve } from "./shelf.ts";
import { trackedFiles } from "./tracked.ts";

/** Every stream works on its own branch, under this prefix. */
const BRANCH_PREFIX = "boros/";

/** What ends each entry when git is asked for a list that a program reads. */
const ENTRY_END = "\0";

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
  private readonly remoteRetries: Retries;
  private readonly endingWaits: Retries;
  private readonly aside: FoldersMovedAside;
  /** The repositories and the workspaces that this boros already made ready. */
  private readonly readied = new Readied();
  /** The last operation on each repository that the others must not overlap. */
  private readonly turns = new Map<string, Promise<unknown>>();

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
    aside: FoldersMovedAside = {},
  ) {
    this.workspacesDir = resolve(workspacesDir);
    this.retries = retries;
    this.remoteRetries = remoteRetries;
    this.endingWaits = endingWaits;
    this.aside = aside;
  }

  private readonly pathOf = (stream: StreamId): string => join(this.workspacesDir, stream);

  /**
   * Runs an operation that changes what the workspaces of a repository share: the list of
   * workspaces, or the trunk. Streams work at the same time, and two of these at once would step on
   * each other, so each waits for the one before. Work inside one workspace needs no turn.
   */
  private inTurn<Value>(repository: string, operation: () => Promise<Value>): Promise<Value> {
    const before = this.turns.get(repository) ?? Promise.resolve();
    const mine = before.then(operation, operation);
    const settled = mine.catch(() => undefined);
    this.turns.set(repository, settled);
    return mine;
  }

  /**
   * Makes the repository of a project ready the first time this boros works in it: in a turn of
   * its own, before any stream works there. A git that an earlier boros left at work in it is
   * ended, and the locks on what its workspaces share are removed. Never again after that: a lock
   * that is found later is held by a git of this boros, as when two streams work at once.
   */
  private repositoryReady(project: ProjectConfig): Promise<void> {
    const { repository, trunk } = project;
    const locks = repositoryLocks(repository, trunk);
    return this.readied.once(repository, () =>
      this.inTurn(repository, () => madeReady(repository, locks, this.endingWaits)),
    );
  }

  /** The same for the workspace of a stream, the first time this boros works in it, after its repository. */
  private async workspaceReady(project: ProjectConfig, stream: StreamId, checkout: Bound): Promise<void> {
    await this.repositoryReady(project);
    const locks = workspaceLocks(project.repository, checkout.gitDir, `${BRANCH_PREFIX}${stream}`);
    await this.readied.once(checkout.gitDir, () => madeReady(checkout.gitDir, locks, this.endingWaits));
  }

  private async create(project: ProjectConfig, stream: StreamId, path: string): Promise<Bound> {
    const branch = `${BRANCH_PREFIX}${stream}`;
    const there = await clearPlaceUnlessWorkspaceIsThere({ project, stream, path, branch }, this.aside);
    if (there) return there;
    await mkdir(this.workspacesDir, { recursive: true });
    await git(project.repository, ["worktree", "prune"]);
    const hasBranch = (await git(project.repository, ["rev-parse", branchRef(branch)])).ok;
    // A stream that starts now starts from what the remote holds now.
    const remote = hasBranch ? undefined : remoteOf(project);
    if (remote) await followRemote(project.repository, project.trunk, remote, this.remoteRetries);
    const add = hasBranch
      ? ["worktree", "add", "--lock", path, branch]
      : ["worktree", "add", "--lock", "-b", branch, path, trunkOf(project)];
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
  async marksLeft(project: ProjectConfig, stream: StreamId): Promise<MarkLeft[]> {
    return marksLeftIn(await this.existing(project, stream));
  }

  async locate(project: ProjectConfig, stream: StreamId): Promise<WorkspaceRef> {
    return { stream, path: (await this.existing(project, stream)).workTree };
  }

  /**
   * Where the commit of a step goes: on top of the newest commit that boros made for another step
   * of this stream, or on the commit where the branch left the trunk when there is none. Everything
   * after that belongs to this step, whoever committed it.
   */
  private async baseOf(
    checkout: Bound,
    project: ProjectConfig,
    stream: StreamId,
    step: number,
  ): Promise<string> {
    const fork = await outputInside(checkout, ["merge-base", "HEAD", trunkOf(project)]);
    // `%x00` asks git for the byte that ends an entry: an argument cannot hold that byte itself.
    const listed = ["log", "--first-parent", "--format=%H%n%B%x00", `${fork}..HEAD`];
    const commits = (await outputInside(checkout, listed)).split(ENTRY_END);
    const ofThisStep = `${ownMark(stream)}step ${step} `;
    for (const commit of commits) {
      const [id = "", ...message] = commit.trim().split("\n");
      const marks = message.filter((line) => line.startsWith(ownMark(stream)));
      if (marks.some((line) => !line.startsWith(ofThisStep))) return id;
    }
    return fork;
  }

  async seal(project: ProjectConfig, stream: StreamId, label: SealLabel): Promise<CommitId> {
    const checkout = await this.existing(project, stream);
    const branch = `${BRANCH_PREFIX}${stream}`;
    const trailer = trailerOf(stream, label);
    // The boros that sealed it may have died right after, before it left the workspace as a seal does.
    const done = await isSealed(checkout, project.repository, branch, trailer);
    if (done) return settled(checkout, project.repository, branch);
    // A step ends in one commit, which boros makes, where the step began: a commit that the run made
    // by itself is folded in, and so is the commit of this same step from before a review.
    const base = await this.baseOf(checkout, project, stream, label.step);
    return sealOn(checkout, project.repository, { branch, base, message: messageOf(label, trailer) });
  }

  async candidate(project: ProjectConfig, stream: StreamId, round: EffectId): Promise<Candidate> {
    const checkout = await this.existing(project, stream);
    const commit = await candidateOf(checkout, project.repository, `${BRANCH_PREFIX}${stream}`, round);
    const patch = patchBeside(exportOf(this.workspacesDir, stream));
    await writePatch(checkout, commit, trunkOf(project), patch);
    return { commit, patch };
  }

  async keptCandidate(project: ProjectConfig, stream: StreamId): Promise<CommitId | undefined> {
    return keptCandidateOf(await this.existing(project, stream), `${BRANCH_PREFIX}${stream}`);
  }

  async renewCandidate(project: ProjectConfig, stream: StreamId, round: EffectId): Promise<CommitId> {
    const checkout = await this.existing(project, stream);
    return renewedOf(checkout, project.repository, `${BRANCH_PREFIX}${stream}`, round);
  }

  async added(project: ProjectConfig, stream: StreamId, candidate: CommitId): Promise<AddedLine[]> {
    return addedLinesOf(await this.existing(project, stream), candidate, trunkOf(project));
  }

  async export(project: ProjectConfig, stream: StreamId, candidate: CommitId): Promise<string> {
    const into = exportOf(this.workspacesDir, stream);
    await exportTree(await this.existing(project, stream), candidate, into);
    return into;
  }

  /** Reading the remote may move the trunk, so it waits for its turn. */
  async onTrunk(project: ProjectConfig, _stream: StreamId, candidate: CommitId): Promise<CommitId> {
    await this.repositoryReady(project);
    return this.inTurn(project.repository, () => onTrunkOf(project, candidate, this.remoteRetries));
  }

  async offer(project: ProjectConfig, stream: StreamId, candidate: CommitId): Promise<void> {
    const remote = remoteOf(project);
    if (!remote)
      throw new Error(`The project ${project.id} has no remote to offer the work of ${stream} to.`);
    await this.repositoryReady(project);
    await offerTo(project.repository, remote, stream, candidate);
  }

  /**
   * The files that git tracks in the workspace of a stream, as paths from its top. It is not a
   * question of the port: whatever makes the map of a project asks it, through the entry point.
   * It reads only, so it waits for no turn.
   */
  async tracked(project: ProjectConfig, stream: StreamId): Promise<string[]> {
    return trackedFiles(await this.existing(project, stream));
  }

  async changes(project: ProjectConfig, _stream: StreamId, head: CommitId): Promise<Change> {
    await this.repositoryReady(project);
    return changeSince(project.repository, trunkOf(project), head);
  }

  async integrate(project: ProjectConfig, stream: StreamId, verified: CommitId): Promise<IntegrationOutcome> {
    // Before its turn: making the repository ready, and bringing a folder back, take turns of their own.
    await this.found(project, stream);
    return this.inTurn(project.repository, () => this.integrateInTurn(project, stream, verified));
  }

  async shelve(project: ProjectConfig, stream: StreamId): Promise<void> {
    await this.repositoryReady(project);
    const checkout = await checkoutAt(project.repository, this.pathOf(stream));
    if (checkout) await this.workspaceReady(project, stream, checkout);
    const shelf = { repository: project.repository, branch: `${BRANCH_PREFIX}${stream}` };
    await this.inTurn(project.repository, () => shelve(shelf, checkout));
  }

  private async integrateInTurn(project: ProjectConfig, stream: StreamId, verified: CommitId) {
    const checkout = await checkoutAt(project.repository, this.pathOf(stream));
    if (checkout) await this.workspaceReady(project, stream, checkout);
    const leftovers = {
      workspace: this.pathOf(stream),
      exported: exportOf(this.workspacesDir, stream),
      patch: patchBeside(exportOf(this.workspacesDir, stream)),
      branch: `${BRANCH_PREFIX}${stream}`,
    };
    const { repository, trunk } = project;
    const { retries, remoteRetries } = this;
    const remote = remoteOf(project);
    return integrateStream(
      { repository, trunk, stream, checkout, leftovers, retries, remote, remoteRetries },
      verified,
    );
  }
}
