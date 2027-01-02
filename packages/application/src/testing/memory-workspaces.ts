import type { CommitId, EffectId, NamedLine, StreamId } from "@boros/kernel";
import type { ClashJoined, OrderToIntegrate, RoundOwed } from "../merge/way-onto-trunk.ts";
import type { CodeMapRequest, MarkLeft, SealLabel, WorkspaceRef, Workspaces } from "../ports.ts";
import { oneLine } from "../shared/text.ts";
import { type MemoryCandidate, MemoryCandidates } from "./memory-candidates.ts";
import { listFilesAsMap } from "./memory-code-map.ts";
import { compareStreamsWithTrunkInMemory } from "./memory-comparison-with-trunk.ts";
import { putFileInFolder, takeFileFromFolder } from "./memory-file-modes.ts";
import { answerFromCommitsInMemory } from "./memory-kept-commits.ts";
import { listMarksInClashingFiles } from "./memory-marks.ts";
import { MemoryOwnChanges } from "./memory-own-changes.ts";
import type { BranchOfOwnCommits } from "./memory-own-commits.ts";
import { listMarkedInCommits, putWorkOnTrunkInMemory, replantInMemory } from "./memory-put-on-trunk.ts";
import { changeBetween, type Files, MemoryPassedFiles, MemoryRepository } from "./memory-repository.ts";
import { answerWayOntoTrunkInMemory } from "./memory-way-onto-trunk.ts";
import { listPathsOfSealInMemory } from "./paths-of-seal.ts";
import { findStepsBehindLinesInMemory } from "./steps-behind-lines.ts";

/** What the repository knows of the workspace of a stream, besides the files in its folder. */
type Workspace = BranchOfOwnCommits & {
  /** The ask of the last seal: asked again under it, the step is not committed again. */
  sealed?: number;
  /** The candidate that is kept: the one of the newest round of gates, until a seal commits it. */
  kept?: MemoryCandidate | undefined;
  /** The commit that held the work of the stream when it was last replanted. */
  replanted?: CommitId;
  /** The files that the last replanting left marked. */
  marked: readonly string[];
  /** What the folder held when the stream was shelved, until something that needs the folder brings it back. */
  shelf?: Files | undefined;
  messageOfLastSeal?: string;
};

/**
 * The workspaces of streams in memory, over a repository in memory: what stands behind the port
 * `Workspaces` in the world of the tests. It passes the contract of that port, the same one that
 * the adapter of git passes, so a use case that works here is not contradicted there. A test
 * writes a file in the folder of a workspace as a run would, and moves the trunk as other work does.
 */
export class MemoryWorkspaces {
  readonly repository = new MemoryRepository();
  private readonly streams = new Map<StreamId, Workspace>();
  private readonly folders = new Map<string, Files>();
  private readonly offers = new Map<StreamId, CommitId>();
  private readonly reviewed = new Set<CommitId>();
  readonly passedFiles = new MemoryPassedFiles(this.repository);
  private readonly candidates = new MemoryCandidates(this.repository);
  readonly keptCommits = answerFromCommitsInMemory(this.repository);
  readonly compareWithTrunk = compareStreamsWithTrunkInMemory(this.repository, this.streams, (stream) =>
    this.heldIn(MemoryWorkspaces.refOf(stream).path),
  );

  readonly ownChanges = new MemoryOwnChanges(
    this.repository,
    (stream) => this.existing(stream).headsOfOwnWork,
  );

  readonly wayOntoTrunk = answerWayOntoTrunkInMemory(this.repository, {
    findBranch: (stream) => this.found(stream),
    holdCommit: (stream, commit) => this.hold(stream, this.repository.filesOf(commit)),
    hasPassedFiles: (stream, commit) => this.passedFiles.isSameAsPassedFiles(stream, commit),
  });

  private static refOf(stream: StreamId): WorkspaceRef {
    return { stream, path: `memory://${stream}` };
  }

  private static folderOfCopy(stream: StreamId): string {
    return `${MemoryWorkspaces.refOf(stream).path}/tree`;
  }

  /** Writes a file in a folder, as a run does in its workspace. */
  write(folder: string, path: string, content: string, mode?: string): void {
    this.folders.set(folder, putFileInFolder(this.heldIn(folder), path, content, mode));
  }

  remove(folder: string, path: string): void {
    this.folders.set(folder, takeFileFromFolder(this.heldIn(folder), path));
  }

  /** What a file of a folder says, or nothing when it is not there. */
  read(folder: string, path: string): string | undefined {
    return this.heldIn(folder).get(path);
  }

  /** Every file that a folder holds now, path and content, or nothing for a folder that is not there. */
  filesIn(folder: string): Files | undefined {
    return this.folders.get(folder);
  }

  mapOf(request: CodeMapRequest): string {
    return listFilesAsMap(this.filesIn(request.workspace.path), request);
  }

  /** The candidate of a stream that the remote holds for its checks, or nothing. */
  offered(stream: StreamId): CommitId | undefined {
    return this.offers.get(stream);
  }

  findOfferedRound: Workspaces["findOfferedRound"] = async (_, stream, candidate) =>
    this.repository.keepOnlyRoundOfCandidate(candidate, this.offers.get(stream));

  /** The commit that the branch of a stream is at. */
  headOf = (stream: StreamId): CommitId => this.branchOf(stream).head;

  branchOf(stream: StreamId): Workspace {
    const branch = this.streams.get(stream);
    if (!branch) throw new Error(`The stream ${stream} has no branch.`);
    return branch;
  }

  /** Whether a stream gave its folder back, and what the folder held is kept. */
  isShelved(stream: StreamId): boolean {
    return this.streams.get(stream)?.shelf !== undefined;
  }

  /** The workspace of a stream, if it has one. One that was shelved gets its folder back first, as it was. */
  private found(stream: StreamId): Workspace | undefined {
    const workspace = this.streams.get(stream);
    if (workspace?.shelf) {
      this.hold(stream, workspace.shelf);
      workspace.shelf = undefined;
    }
    return workspace;
  }

  private existing(stream: StreamId): Workspace {
    const found = this.found(stream);
    if (!found) throw new Error(`The workspace of the stream ${stream} is missing.`);
    return found;
  }

  /** The files that a folder holds now. One that nobody wrote in holds none. */
  private heldIn(folder: string): Files {
    return this.folders.get(folder) ?? new Map();
  }

  /** Leaves the folder of a stream holding the given files and nothing else. */
  private hold(stream: StreamId, files: Files): void {
    this.folders.set(MemoryWorkspaces.refOf(stream).path, files);
  }

  /** The workspace of a stream, created on the trunk as it is now when it is missing. */
  private opened(stream: StreamId): Workspace {
    const found = this.found(stream);
    if (found) return found;
    const { trunk } = this.repository;
    const ofCommits = { steps: new Map(), asks: new Map(), headsOfOwnWork: new Map(), joinings: new Map() };
    const created = { head: trunk, marked: [], ...ofCommits };
    this.streams.set(stream, created);
    this.hold(stream, this.repository.filesOf(trunk));
    return created;
  }

  prepare(stream: StreamId): WorkspaceRef {
    const workspace = this.opened(stream);
    this.hold(stream, this.repository.filesOf(workspace.head));
    workspace.marked = listMarkedInCommits(this.repository, workspace);
    return MemoryWorkspaces.refOf(stream);
  }

  keepReviewed(commit: CommitId): void {
    this.repository.refuseUnknown(commit);
    this.reviewed.add(commit);
  }

  isReviewedKept = (commit: CommitId): boolean => this.reviewed.has(commit);

  reopen(stream: StreamId): WorkspaceRef {
    this.opened(stream);
    return MemoryWorkspaces.refOf(stream);
  }

  replant(stream: StreamId): WorkspaceRef {
    this.hold(stream, replantInMemory(this.repository, this.opened(stream)));
    return MemoryWorkspaces.refOf(stream);
  }

  putOnTrunk: Workspaces["putOnTrunk"] = async ({ generated }, stream) => {
    const ref = this.reopen(stream);
    const work = { branch: this.branchOf(stream), held: this.heldIn(ref.path), generated };
    this.hold(stream, putWorkOnTrunkInMemory(this.repository, work));
    return ref;
  };

  marksLeft(stream: StreamId): MarkLeft[] {
    const { marked } = this.existing(stream);
    return listMarksInClashingFiles(this.heldIn(MemoryWorkspaces.refOf(stream).path), marked);
  }

  locate(stream: StreamId): WorkspaceRef {
    this.existing(stream);
    return MemoryWorkspaces.refOf(stream);
  }

  trunkCommitUnder(stream: StreamId, candidate?: CommitId): CommitId {
    const { head } = this.existing(stream);
    return this.repository.forkOf(candidate ?? head);
  }

  /** What the candidate that is kept of a stream holds or, with none kept, what its folder holds now. */
  private keptFiles(stream: StreamId): Files {
    const { kept } = this.existing(stream);
    return kept ? this.repository.filesOf(kept.commit) : this.heldIn(MemoryWorkspaces.refOf(stream).path);
  }

  /** Only the newest candidate of a stream is kept: the round that took it gets it again. */
  private takenBy(stream: StreamId, round: EffectId, files: () => Files): CommitId {
    const workspace = this.existing(stream);
    workspace.kept = this.candidates.takeCandidate({ stream, round, files }, workspace);
    return workspace.kept.commit;
  }

  candidate(stream: StreamId, round: EffectId): CommitId {
    return this.takenBy(stream, round, () => this.heldIn(MemoryWorkspaces.refOf(stream).path));
  }

  keptCandidate(stream: StreamId): CommitId | undefined {
    return this.existing(stream).kept?.commit;
  }

  renewCandidate(stream: StreamId, round: EffectId): CommitId {
    return this.takenBy(stream, round, () => this.keptFiles(stream));
  }

  export(stream: StreamId, candidate: CommitId): string {
    const into = MemoryWorkspaces.folderOfCopy(stream);
    this.folders.set(into, this.repository.filesOf(candidate));
    return into;
  }

  trunkFile(path: string, commit: CommitId = this.repository.trunk): string | undefined {
    return this.repository.filesOf(commit).get(path);
  }

  offer(stream: StreamId, candidate: CommitId): void {
    this.offers.set(stream, candidate);
  }

  /** A step that changes nothing gets no commit: the branch stays where it was. */
  seal(stream: StreamId, { ask, step, title, issueReferencesAskedByIntent = [] }: SealLabel): CommitId {
    const workspace = this.existing(stream);
    if (workspace.sealed !== ask) {
      const files = this.keptFiles(stream);
      const changed = changeBetween(this.repository.filesOf(workspace.head), files).paths.length > 0;
      if (workspace.steps.get(workspace.head) === step) workspace.asks.delete(workspace.head);
      if (changed) {
        workspace.head = this.repository.commit(files, workspace.head, oneLine(title));
        workspace.steps.set(workspace.head, step);
        workspace.messageOfLastSeal = [title, "", ...issueReferencesAskedByIntent.map(oneLine)].join("\n");
      }
      if (workspace.steps.get(workspace.head) === step) workspace.asks.set(workspace.head, ask);
      workspace.sealed = ask;
    }
    workspace.kept = undefined;
    this.hold(stream, this.repository.filesOf(workspace.head));
    return workspace.head;
  }

  messageOfLastSeal(stream: StreamId): string {
    const { messageOfLastSeal } = this.existing(stream);
    if (messageOfLastSeal === undefined) throw new Error(`The stream ${stream} has no commit of its own.`);
    return messageOfLastSeal;
  }

  pathsChangedBySeal(stream: StreamId, ask: number): string[] {
    return listPathsOfSealInMemory(this.repository, this.existing(stream), ask);
  }

  stepsThatWroteLines(stream: StreamId, judged: CommitId, lines: readonly NamedLine[]): number[] {
    return findStepsBehindLinesInMemory(this.repository, this.branchOf(stream), judged, lines);
  }

  /**
   * A stream that is shelved has no folder, and what the folder held is kept for when it is needed
   * again. One that has no workspace, or is shelved already, is left as it is.
   */
  shelve(stream: StreamId): void {
    const workspace = this.streams.get(stream);
    const folder = MemoryWorkspaces.refOf(stream).path;
    const held = this.folders.get(folder);
    if (!workspace || !held) return;
    workspace.shelf = held;
    this.folders.delete(folder);
  }

  discard(stream: StreamId): void {
    this.streams.delete(stream);
    this.passedFiles.forgetPassedCommit(stream);
    this.folders.delete(MemoryWorkspaces.refOf(stream).path);
    this.folders.delete(MemoryWorkspaces.folderOfCopy(stream));
  }

  integrate<Owed extends RoundOwed, Joined extends ClashJoined>(...order: OrderToIntegrate<Owed, Joined>) {
    const [project, stream, verified, roundOwed, wish] = order;
    const outcome = this.wayOntoTrunk.moveBranchOnTrunk(project, stream, verified, wish);
    if (outcome.kind === "rebased" || outcome.kind === "conflict" || outcome.kind === "joined")
      return outcome;
    const havePassed = this.passedFiles.isSameAsPassedFiles(stream, verified);
    if (outcome.kind === "on_top" && roundOwed && !havePassed) return roundOwed;
    if (outcome.kind === "on_top") this.repository.trunk = verified;
    this.discard(stream);
    const commit = outcome.kind === "in_trunk" ? outcome.commit : verified;
    return { kind: "merged" as const, commit };
  }
}
