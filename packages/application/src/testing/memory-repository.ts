import { type AddedLine, type Change, type CommitId, CommitIdSchema } from "@boros/kernel";
import { compareLinesOfTexts } from "./line-diff.ts";

/** What each file of a folder or of a commit says, by its path. */
export type Files = ReadonlyMap<string, string>;

/** A commit: its files, and the commits it grew from, the oldest first and itself last. */
type Commit = { readonly files: Files; readonly line: readonly CommitId[] };

/** The lines that git writes around the two versions of a file that clashed. */
const BEFORE_OURS = "<<<<<<< the trunk\n";
const BETWEEN = "=======\n";
const AFTER_THEIRS = ">>>>>>> the stream\n";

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

/**
 * A repository in memory: commits that hold files, and a trunk. It does what the application is
 * owed by a real one and no more. Two things are simpler here than in git, and a test that needs
 * the difference belongs with the real adapter: no file is ever removed, and two changes clash
 * when they are to the same file, where git looks at the lines.
 */
export class MemoryRepository {
  private readonly commits = new Map<CommitId, Commit>();
  /** The commit made of each candidate on each trunk, so that it is the same one when asked again, as git's is. */
  private readonly onTrunks = new Map<string, CommitId>();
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

  refuseUnknown(commit: CommitId): void {
    this.known(commit);
  }

  /** Makes a commit that holds the given files, on top of another, or of nothing. */
  commit(files: Files, parent?: CommitId): CommitId {
    const id = MemoryRepository.idOf(this.commits.size);
    const before = parent === undefined ? [] : this.known(parent).line;
    this.commits.set(id, { files, line: [...before, id] });
    return id;
  }

  filesOf(commit: CommitId): Files {
    return this.known(commit).files;
  }

  /** Whether one commit has another among the commits it grew from, or is that commit. */
  isAncestor(ancestor: CommitId, descendant: CommitId): boolean {
    return this.known(descendant).line.includes(ancestor);
  }

  /** Where the line of a commit left the trunk: the newest commit that both grew from. */
  private forkOf(commit: CommitId): CommitId {
    const ofTrunk = this.known(this.trunk).line;
    return this.known(commit).line.reduce((fork, each, at) => (ofTrunk[at] === each ? each : fork));
  }

  /** What a commit changed since its line left the trunk, whatever the trunk did since. */
  changeSince(head: CommitId): Change {
    return changeBetween(this.filesOf(this.forkOf(head)), this.filesOf(head));
  }

  addedSince(head: CommitId): AddedLine[] {
    const before = this.filesOf(this.forkOf(head));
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
    this.trunk = this.commit(new Map([...this.filesOf(this.trunk), [path, content]]), this.trunk);
  }

  /**
   * The work of a commit put on top of the trunk as it is now: the files of the trunk, with what the
   * commit changed since it left it. A file that the trunk changed too holds both versions, between
   * the marks that git writes, and is named among the ones that clash.
   */
  onTop(work: CommitId): { files: Files; clashing: string[] } {
    const base = this.filesOf(this.forkOf(work));
    const ours = this.filesOf(this.trunk);
    const files = new Map(ours);
    const clashing: string[] = [];
    for (const [path, theirs] of this.filesOf(work)) {
      if (theirs === said(base, path)) continue;
      const untouched = said(ours, path) === said(base, path);
      if (!untouched) clashing.push(path);
      files.set(
        path,
        untouched ? theirs : `${BEFORE_OURS}${said(ours, path)}${BETWEEN}${theirs}${AFTER_THEIRS}`,
      );
    }
    return { files, clashing };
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
}
