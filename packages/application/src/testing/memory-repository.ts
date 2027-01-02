import {
  type AddedLine,
  type Change,
  type CommitId,
  CommitIdSchema,
  countAndNameClashingPaths,
  type IntegrationOutcome,
  type StreamId,
} from "@boros/kernel";
import type { ReaderOfTrunk } from "../merge/reader-of-trunk.ts";
import type { RebasedStream } from "../merge/way-onto-trunk.ts";
import type { Workspaces } from "../ports.ts";
import { compareLinesOfTexts } from "./line-diff.ts";
import { answerFilesOfTrunkInMemory, answerMovesInMemory } from "./memory-files-of-trunk.ts";

/** What each file of a folder or of a commit says, by its path. */
export type Files = ReadonlyMap<string, string> & { readonly modes?: ReadonlyMap<string, string> };

/** A commit: its files, and the commits it grew from, the oldest first and itself last. */
type Commit = { readonly files: Files; readonly line: readonly CommitId[]; readonly title: string };

type ReplayedCommit = { readonly was: CommitId; readonly made: CommitId };

export type Replay =
  | { readonly kind: "replayed"; readonly commits: readonly ReplayedCommit[] }
  | Extract<IntegrationOutcome, { readonly kind: "conflict" }>;

/** The lines that git writes around the two versions of a file that clashed. */
const BEFORE_OURS = "<<<<<<< the trunk\n";
const BETWEEN = "=======\n";
const AFTER_THEIRS = ">>>>>>> the stream\n";

const SHORTENED_COMMIT_ID = /^[0-9a-f]{7,40}$/;

/** What a file says. One that is not there says nothing, like one that is empty. */
export function said(files: Files, path: string): string {
  return files.get(path) ?? "";
}

/** What one set of files changed compared with another: the files, the lines, and the files that lost any. */
export function changeBetween(before: Files, after: Files): Change {
  const all = [...new Set([...before.keys(), ...after.keys()])].sort();
  const paths = all.filter((path) => said(before, path) !== said(after, path));
  const compared = (path: string) => compareLinesOfTexts(said(before, path), said(after, path));
  const removed = (path: string) => compared(path).removed;
  const added = (path: string) => compared(path).added.length;
  const lines = paths.reduce((sum, path) => sum + removed(path) + added(path), 0);
  return { paths, lines, tookFrom: paths.filter((path) => removed(path) > 0) };
}

export function putChangeOnTopOf(
  ours: Files,
  base: Files,
  theirs: Files,
): { files: Files; clashing: string[] } {
  const files = new Map(ours);
  const clashing: string[] = [];
  for (const path of new Set([...theirs.keys(), ...base.keys()])) {
    const changed = said(theirs, path);
    if (changed === said(base, path)) continue;
    const untouched = said(ours, path) === said(base, path);
    if (!untouched) clashing.push(path);
    if (untouched && !theirs.has(path)) files.delete(path);
    else
      files.set(
        path,
        untouched ? changed : `${BEFORE_OURS}${said(ours, path)}${BETWEEN}${changed}${AFTER_THEIRS}`,
      );
  }
  return { files, clashing: clashing.sort() };
}

export class MemoryRepository {
  private readonly commits = new Map<CommitId, Commit>();
  /** The commit made of each candidate on each trunk, so that it is the same one when asked again, as git's is. */
  private readonly onTrunks = new Map<string, CommitId>();
  private readonly firstMadeAs = new Map<CommitId, CommitId>();
  private readonly madeAgain = new Map<string, CommitId>();
  /** The commit that the trunk is at. The first one holds no file. */
  trunk: CommitId = this.commit(new Map());

  /** The name of the nth commit that a repository makes. */
  static idOf(n: number): CommitId {
    return CommitIdSchema.parse(n.toString(16).padStart(40, "0"));
  }

  private known(commit: CommitId): Commit {
    const found = this.commits.get(commit);
    if (!found) throw new Error(`The commit ${commit} is not in the repository.`);
    return found;
  }

  isKnown(commit: CommitId): boolean {
    return this.commits.has(commit);
  }

  refuseUnknown(commit: CommitId): void {
    this.known(commit);
  }

  /** Makes a commit that holds the given files, on top of another, or of nothing. */
  commit(files: Files, parent?: CommitId, title = ""): CommitId {
    const id = MemoryRepository.idOf(this.commits.size);
    const before = parent === undefined ? [] : this.known(parent).line;
    this.commits.set(id, { files, line: [...before, id], title });
    return id;
  }

  titleOf(commit: CommitId): string {
    return this.known(commit).title;
  }

  filesOf(commit: CommitId): Files {
    return this.known(commit).files;
  }

  holdSameFiles(one: CommitId, other: CommitId): boolean {
    return this.isHolding(other, this.filesOf(one));
  }

  isHolding(commit: CommitId, files: Files): boolean {
    const others = this.filesOf(commit);
    return files.size === others.size && [...files].every(([path, content]) => others.get(path) === content);
  }

  lineOf(commit: CommitId): readonly CommitId[] {
    return this.known(commit).line;
  }

  /** Whether one commit has another among the commits it grew from, or is that commit. */
  isAncestor(ancestor: CommitId, descendant: CommitId): boolean {
    return this.known(descendant).line.includes(ancestor);
  }

  listFilesOfTrunk = answerFilesOfTrunkInMemory(this);
  listMovesOldestFirst = answerMovesInMemory(this);

  findCommitOnTrunk: ReaderOfTrunk["findCommitOnTrunk"] = async (_, named, trunk) => {
    if (!SHORTENED_COMMIT_ID.test(named)) return undefined;
    const found = this.known(trunk).line.filter((commit) => commit.startsWith(named));
    return found.length === 1 ? found[0] : undefined;
  };

  listPathsChangedOnTrunk: ReaderOfTrunk["listPathsChangedOnTrunk"] = async (_, since, trunk) => {
    if (!this.isAncestor(since, trunk)) return undefined;
    return changeBetween(this.filesOf(since), this.filesOf(trunk)).paths;
  };

  listPathsOfLastChangesOnTrunk: ReaderOfTrunk["listPathsOfLastChangesOnTrunk"] = async (_, mostChanges) => {
    const line = this.lineOf(this.trunk);
    const changes = line.map((commit, place) => {
      const parent = line[place - 1];
      return changeBetween(parent === undefined ? new Map() : this.filesOf(parent), this.filesOf(commit));
    });
    return changes
      .map(({ paths }) => paths)
      .reverse()
      .slice(0, mostChanges);
  };

  /** Where the line of a commit left the trunk: the newest commit that both grew from. */
  forkOf(commit: CommitId): CommitId {
    return this.findNewestCommitUnder(commit, []);
  }

  findNewestCommitUnder(commit: CommitId, placesOnOthers: readonly CommitId[]): CommitId {
    const lines = [this.trunk, ...placesOnOthers].map((place) => this.lineOf(place));
    return this.lineOf(commit).reduce((under, each) =>
      lines.some((line) => line.includes(each)) ? each : under,
    );
  }

  /** What a commit changed since its line left the trunk, whatever the trunk did since. */
  changeSince(head: CommitId): Change {
    return changeBetween(this.filesOf(this.forkOf(head)), this.filesOf(head));
  }

  addedSince(under: CommitId, head: CommitId): AddedLine[] {
    const before = this.filesOf(under);
    const after = this.filesOf(head);
    const paths = changeBetween(before, after).paths;
    return paths.flatMap((path) =>
      compareLinesOfTexts(said(before, path), said(after, path)).added.map(
        (added): AddedLine => ({ file: { kind: "named", path }, ...added }),
      ),
    );
  }

  /** Other work enters the trunk: a commit on top of it that changes one file. */
  land(path: string, content: string): void {
    const files = new Map([...this.filesOf(this.trunk), [path, content]]);
    this.trunk = this.commit(files, this.trunk, `Change ${path} elsewhere`);
  }

  /**
   * The work of a commit put on top of the trunk as it is now: the files of the trunk, with what the
   * commit changed since it left it. A file that the trunk changed too holds both versions, between
   * the marks that git writes, and is named among the ones that clash.
   */
  onTop(work: CommitId, since = this.forkOf(work), place = this.trunk): { files: Files; clashing: string[] } {
    return putChangeOnTopOf(this.filesOf(place), this.filesOf(since), this.filesOf(work));
  }

  private makeCommitAgain(was: CommitId, files: Files, onto: CommitId): CommitId {
    const first = this.firstMadeAs.get(was) ?? was;
    const key = `${first} on ${onto}`;
    const isAlreadyThere = this.lineOf(first).at(-2) === onto;
    const made = isAlreadyThere
      ? first
      : (this.madeAgain.get(key) ?? this.commit(files, onto, this.titleOf(was)));
    this.madeAgain.set(key, made);
    if (made !== first) this.firstMadeAs.set(made, first);
    return made;
  }

  makeJoinedCommit(was: CommitId, files: Files, onto: CommitId): CommitId {
    const key = `${was} joined on ${onto}`;
    const made = this.madeAgain.get(key) ?? this.commit(files, onto, this.titleOf(was));
    this.madeAgain.set(key, made);
    return made;
  }

  replayOnTrunk = (head: CommitId): Replay => this.replayOn(this.trunk, head, this.forkOf(head));

  replayOn(place: CommitId, head: CommitId, since: CommitId): Replay {
    const line = this.lineOf(head);
    let before = since;
    let onto = place;
    const replayed: ReplayedCommit[] = [];
    for (const was of line.slice(line.indexOf(before) + 1)) {
      const onTop = putChangeOnTopOf(this.filesOf(onto), this.filesOf(before), this.filesOf(was));
      if (onTop.clashing.length > 0) {
        const ofWholeWork = this.onTop(head, since, place).clashing;
        const paths = ofWholeWork.length > 0 ? ofWholeWork : onTop.clashing;
        return { kind: "conflict", clashing: countAndNameClashingPaths(paths) };
      }
      onto = this.makeCommitAgain(was, onTop.files, onto);
      replayed.push({ was, made: onto });
      before = was;
    }
    return { kind: "replayed", commits: replayed };
  }

  private nameWorkAsFirstMade(head: CommitId): string {
    const line = this.lineOf(head);
    const sinceTrunk = line.slice(line.indexOf(this.forkOf(head)) + 1);
    return sinceTrunk.map((commit) => this.firstMadeAs.get(commit) ?? commit).join(" ");
  }

  answerRebased(verified: CommitId, head: CommitId): RebasedStream {
    const isReplayOfVerified =
      this.isKnown(verified) && this.nameWorkAsFirstMade(head) === this.nameWorkAsFirstMade(verified);
    return { kind: "rebased", head, ...(isReplayOfVerified ? { onto: this.forkOf(head) } : {}) };
  }

  /**
   * A candidate as it would be in the trunk as it is now: itself when the trunk is under it or when
   * the two clash, and otherwise one commit on top of the trunk with the files of both.
   */
  onTrunk(candidate: CommitId): CommitId {
    if (this.isAncestor(this.trunk, candidate)) return candidate;
    const { files, clashing } = this.onTop(candidate);
    if (clashing.length > 0) return candidate;
    const key = `${candidate} on ${this.trunk}`;
    const made = this.onTrunks.get(key) ?? this.commit(files, this.trunk);
    this.onTrunks.set(key, made);
    return made;
  }

  keepOnlyRoundOfCandidate(candidate: CommitId, offered: CommitId | undefined): CommitId | undefined {
    const putOnTrunk = this.lineOf(this.trunk).map((under) => this.onTrunks.get(`${candidate} on ${under}`));
    return [candidate, ...putOnTrunk].find((round) => round === offered);
  }
}

export class MemoryPassedFiles {
  private readonly passedCommits = new Map<StreamId, CommitId>();
  private readonly repository: MemoryRepository;

  constructor(repository: MemoryRepository) {
    this.repository = repository;
  }

  hasFilesPassedByRemoteChecks: Workspaces["hasFilesPassedByRemoteChecks"] = async (_, stream, commit) =>
    this.isSameAsPassedFiles(stream, commit);

  keepFilesPassedByRemoteChecks: Workspaces["keepFilesPassedByRemoteChecks"] = async (_, stream, commit) => {
    this.passedCommits.set(stream, commit);
  };

  isSameAsPassedFiles(stream: StreamId, commit: CommitId): boolean {
    const passed = this.passedCommits.get(stream);
    return passed !== undefined && this.repository.holdSameFiles(passed, commit);
  }

  forgetPassedCommit(stream: StreamId): void {
    this.passedCommits.delete(stream);
  }
}
