import type { AddedLine, CommitId, EffectId, IntegrationOutcome, StreamId } from "@boros/kernel";
import type { CodeMapRequest, MarkLeft, SealLabel, WorkspaceRef } from "../ports.ts";
import { oneLine } from "../text.ts";
import { changeBetween, type Files, MemoryRepository, said } from "./memory-repository.ts";

/** What a map of a folder in memory says first when it was cut: a map that is cut says so, as the port asks. */
const CUT_NOTICE = "Cut to fit:";

/** What a map of a folder in memory says when it has no room for its notice: five characters at most, as the port asks. */
const CUT_SHORTEST = "Cut.";

/** The start of a line that git writes before or after the two versions of a clash. */
const MARK_LINE = /^(<{7}|>{7}) /;

/** What the repository knows of the workspace of a stream, besides the files in its folder. */
type Workspace = {
  /** The commit that the branch of the stream is at. */
  head: CommitId;
  /** The ask of the last seal: asked again under it, the step is not committed again. */
  sealed?: number;
  /** The candidate that is kept: the one of the newest round of gates, until a seal commits it. */
  kept?: { readonly round: EffectId; readonly commit: CommitId } | undefined;
  /** The commit that held the work of the stream when it was last replanted. */
  replanted?: CommitId;
  /** The files that the last replanting left marked. */
  marked: readonly string[];
  /** What the folder held when the stream was shelved, until something that needs the folder brings it back. */
  shelf?: Files | undefined;
  readonly steps: Map<CommitId, number | undefined>;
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

  private static refOf(stream: StreamId): WorkspaceRef {
    return { stream, path: `memory://${stream}` };
  }

  /** Writes a file in a folder, as a run does in its workspace. */
  write(folder: string, path: string, content: string): void {
    this.folders.set(folder, new Map([...this.heldIn(folder), [path, content]]));
  }

  remove(folder: string, path: string): void {
    this.folders.set(folder, new Map([...this.heldIn(folder)].filter(([held]) => held !== path)));
  }

  /** What a file of a folder says, or nothing when it is not there. */
  read(folder: string, path: string): string | undefined {
    return this.heldIn(folder).get(path);
  }

  /** Every file that a folder holds now, path and content, or nothing for a folder that is not there. */
  filesIn(folder: string): Files | undefined {
    return this.folders.get(folder);
  }

  /**
   * The map of a project as a folder in memory gives it: a line that names the project, and a line
   * for each file of the folder. A map that does not fit is cut, and says so first: with its notice
   * when there is room for it, else in one word, else it is the empty text, which is no map. It fails
   * for a folder that is not there.
   */
  mapOf({ project, workspace, maxChars }: CodeMapRequest): string {
    const files = this.filesIn(workspace.path);
    if (!files) throw new Error(`The workspace ${workspace.path} is not there.`);
    const whole = [`The project ${project.id} is one module.`, ...files.keys()].join("\n");
    if (whole.length <= maxChars) return whole;
    if (CUT_NOTICE.length <= maxChars) return `${CUT_NOTICE} ${whole}`.slice(0, maxChars);
    return CUT_SHORTEST.length <= maxChars ? CUT_SHORTEST : "";
  }

  /** The candidate of a stream that the remote holds for its checks, or nothing. */
  offered(stream: StreamId): CommitId | undefined {
    return this.offers.get(stream);
  }

  /** The commit that the branch of a stream is at. */
  headOf(stream: StreamId): CommitId {
    return this.existing(stream).head;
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
    const created = { head: trunk, marked: [], steps: new Map() };
    this.streams.set(stream, created);
    this.hold(stream, this.repository.filesOf(trunk));
    return created;
  }

  prepare(stream: StreamId): WorkspaceRef {
    const workspace = this.opened(stream);
    this.hold(stream, this.repository.filesOf(workspace.head));
    workspace.marked = [];
    return MemoryWorkspaces.refOf(stream);
  }

  keepReviewed(commit: CommitId): void {
    this.repository.refuseUnknown(commit);
    this.reviewed.add(commit);
  }

  isReviewedKept(commit: CommitId): boolean {
    return this.reviewed.has(commit);
  }

  reopen(stream: StreamId): WorkspaceRef {
    this.opened(stream);
    return MemoryWorkspaces.refOf(stream);
  }

  /** A branch that the trunk already holds is one that this was started on before: its work was kept. */
  replant(stream: StreamId): WorkspaceRef {
    const workspace = this.opened(stream);
    const { repository } = this;
    if (!repository.isAncestor(workspace.head, repository.trunk)) workspace.replanted = workspace.head;
    if (workspace.replanted === undefined) throw new Error(`The stream ${stream} has no work to replant.`);
    const { files, clashing } = repository.onTop(workspace.replanted);
    workspace.head = repository.trunk;
    workspace.marked = clashing;
    this.hold(stream, files);
    return MemoryWorkspaces.refOf(stream);
  }

  marksLeft(stream: StreamId): MarkLeft[] {
    const { marked } = this.existing(stream);
    const held = this.heldIn(MemoryWorkspaces.refOf(stream).path);
    return marked.flatMap((path) => {
      const lines = said(held, path).split("\n");
      return lines.flatMap((text, at) => (MARK_LINE.test(text) ? [{ path, line: at + 1, text }] : []));
    });
  }

  locate(stream: StreamId): WorkspaceRef {
    this.existing(stream);
    return MemoryWorkspaces.refOf(stream);
  }

  trunkCommitUnder(stream: StreamId): CommitId {
    return this.repository.forkOf(this.existing(stream).head);
  }

  /** What the candidate that is kept of a stream holds or, with none kept, what its folder holds now. */
  private keptFiles(stream: StreamId): Files {
    const { kept } = this.existing(stream);
    return kept ? this.repository.filesOf(kept.commit) : this.heldIn(MemoryWorkspaces.refOf(stream).path);
  }

  /** Only the newest candidate of a stream is kept: the round that took it gets it again. */
  private takenBy(stream: StreamId, round: EffectId, files: () => Files): CommitId {
    const workspace = this.existing(stream);
    if (workspace.kept?.round !== round) {
      workspace.kept = { round, commit: this.repository.commit(files(), workspace.head) };
    }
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

  added(stream: StreamId, candidate: CommitId): AddedLine[] {
    this.existing(stream);
    return this.repository.addedSince(candidate);
  }

  export(stream: StreamId, candidate: CommitId): string {
    const into = `${MemoryWorkspaces.refOf(stream).path}/tree`;
    this.folders.set(into, this.repository.filesOf(candidate));
    return into;
  }

  onTrunk(candidate: CommitId): CommitId {
    return this.repository.onTrunk(candidate);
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
    const { repository } = this;
    if (workspace.sealed !== ask) {
      const files = this.keptFiles(stream);
      const changed = changeBetween(repository.filesOf(workspace.head), files).paths.length > 0;
      if (changed) {
        workspace.head = repository.commit(files, workspace.head);
        workspace.steps.set(workspace.head, step);
        workspace.messageOfLastSeal = [title, "", ...issueReferencesAskedByIntent.map(oneLine)].join("\n");
      }
      workspace.sealed = ask;
    }
    workspace.kept = undefined;
    this.hold(stream, repository.filesOf(workspace.head));
    return workspace.head;
  }

  messageOfLastSeal(stream: StreamId): string {
    const { messageOfLastSeal } = this.existing(stream);
    if (messageOfLastSeal === undefined) throw new Error(`The stream ${stream} has no commit of its own.`);
    return messageOfLastSeal;
  }

  pathsChangedByStep(stream: StreamId, step: number): string[] {
    const { head, steps } = this.existing(stream);
    const { repository } = this;
    const began = repository.lineOf(head).findLast((commit) => steps.get(commit) !== step) ?? head;
    return changeBetween(repository.filesOf(began), repository.filesOf(head)).paths;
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

  /** A stream that is in the trunk gives its workspace back, as with git: it never works again. */
  private inTheTrunk(stream: StreamId, commit: CommitId): IntegrationOutcome {
    this.streams.delete(stream);
    this.folders.delete(MemoryWorkspaces.refOf(stream).path);
    return { kind: "merged", commit };
  }

  integrate(stream: StreamId, verified: CommitId): IntegrationOutcome {
    const { repository } = this;
    const workspace = this.found(stream);
    if (!workspace) {
      if (repository.isAncestor(verified, repository.trunk)) return { kind: "merged", commit: verified };
      throw new Error(`The workspace of the stream ${stream} is missing.`);
    }
    if (workspace.head !== verified) return { kind: "rebased", head: workspace.head };
    if (repository.isAncestor(repository.trunk, workspace.head)) {
      repository.trunk = workspace.head;
      return this.inTheTrunk(stream, workspace.head);
    }
    const replay = repository.replayOnTrunk(workspace.head);
    if (replay.kind === "conflict") return replay;
    for (const { was, made } of replay.commits) {
      workspace.steps.set(made, workspace.steps.get(was));
      workspace.head = made;
    }
    this.hold(stream, repository.filesOf(workspace.head));
    return { kind: "rebased", head: workspace.head };
  }
}
