import { dirname } from "node:path";
import { Git } from "../git";
import type { PathFate, ScopeHistory } from "./scope-refresh";

/** A file took a path's content when at least this share of its significant lines comes from that path. */
export const SUCCESSOR_SHARE = 0.5;
/** Below SUCCESSOR_SHARE but at least this share: maybe a successor, the judge decides. */
export const CANDIDATE_SHARE = 0.2;
/** A path that kept its name was split when a merge removed at least this share of its lines. */
const SPLIT_SHARE = 0.5;
/** Files shorter than this many significant lines are never split. */
const MIN_SPLIT_LINES = 20;
/** Fewer significant lines than this say nothing about where a file's content came from. */
const MIN_EVIDENCE_LINES = 3;
/** How many moves of the same content are followed. */
const MAX_DEPTH = 3;

/** Lines that carry content: not blank, not punctuation alone, not too short to tell files apart. */
export function significantLines(text: string): string[] {
  return text
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length >= 12 && /[A-Za-z0-9]/.test(l));
}

/** The share of `file`'s significant lines that appear in `source`; 0 when the file has too few to tell. */
export function shareFrom(source: ReadonlySet<string>, file: string): number {
  const lines = significantLines(file);
  if (lines.length < MIN_EVIDENCE_LINES) return 0;
  return lines.filter((l) => source.has(l)).length / lines.length;
}

/** Where the refresh reads from: a ref of the default branch, and the point the card was planned at. */
export interface HistoryRange {
  /** The default branch's ref, e.g. "origin/main". */
  ref: string;
  /** The default branch's commit at the card's last refresh, when known: only later merges count. */
  sinceSha: string | null;
  /** When the card was created (ISO): only merges after it count, when no refresh is known. */
  sinceDate: string;
}

/** Git reads of one repository, by their arguments: a refresh pass shares them between its cards (FIX-117). */
export type GitReads = Map<string, Promise<{ ok: boolean; out: string }>>;

/**
 * A repository's default branch read with git, for the scope refresh (FIX-107). Only merges after the card was
 * planned count: a path deleted before is a file the card creates, a path split before was planned as it is now.
 */
export class GitScopeHistory implements ScopeHistory {
  private readonly git: Git;

  private constructor(
    private readonly path: string,
    private readonly range: HistoryRange,
    private readonly tracked: ReadonlySet<string>,
    private readonly reads: GitReads,
  ) {
    this.git = new Git(path);
  }

  /** The history of the checkout at `path` on `range.ref`; `reads` shares git reads with other histories. */
  static async open(
    path: string,
    range: HistoryRange,
    reads: GitReads = new Map(),
  ): Promise<GitScopeHistory> {
    const files = await read(new Git(path), reads, ["ls-tree", "-r", "-z", "--name-only", range.ref]);
    if (!files.ok) throw new Error(`Cannot list the files of ${range.ref} in ${path}: ${files.out}`);
    return new GitScopeHistory(path, range, new Set(files.out.split("\0").filter((f) => f !== "")), reads);
  }

  /** The commit `ref` points at in the checkout at `path`. */
  static async head(path: string, ref: string): Promise<string> {
    return new Git(path).run("rev-parse", "--verify", `${ref}^{commit}`);
  }

  assembled(path: string): boolean {
    if (!/(^|\/)CHANGELOG\.md$/.test(path)) return false;
    const dir = dirname(path);
    const fragments = dir === "." ? "changelog.d/" : `${dir}/changelog.d/`;
    for (const f of this.tracked) if (f.startsWith(fragments)) return true;
    return false;
  }

  async fate(path: string): Promise<PathFate> {
    return this.fateAt(path, 0);
  }

  private async fateAt(path: string, depth: number): Promise<PathFate> {
    if (this.tracked.has(path)) {
      const into = await this.splitInto(path);
      return into.length > 0 ? { kind: "split", into } : { kind: "unchanged" };
    }
    const deletion = await this.lastDeletion(path);
    if (!deletion) return { kind: "new" };
    const { strong, weak } = await this.successors(deletion, path);
    if (strong.length > 0) {
      // A successor a later merge moved again is followed to where it is now.
      const to: string[] = [];
      for (const s of strong) {
        if (this.tracked.has(s)) to.push(s);
        else if (depth < MAX_DEPTH) {
          const next = await this.fateAt(s, depth + 1);
          if (next.kind === "moved") to.push(...next.to);
        }
      }
      if (to.length > 0) return { kind: "moved", to: [...new Set(to)] };
    }
    const candidates = weak.filter((w) => this.tracked.has(w));
    return candidates.length > 0 ? { kind: "ambiguous", candidates } : { kind: "deleted" };
  }

  /** The commits of the range that changed `path`, oldest first. */
  private async commits(path: string, extra: string[] = []): Promise<string[]> {
    const since = this.range.sinceSha
      ? [`${this.range.sinceSha}..${this.range.ref}`]
      : [`--since=${this.range.sinceDate}`, this.range.ref];
    const r = await this.run("log", "--first-parent", "--format=%H", ...extra, ...since, "--", path);
    // A refresh point the branch no longer has (rewritten history) falls back to the card's date.
    if (!r.ok && this.range.sinceSha)
      return new GitScopeHistory(
        this.path,
        { ...this.range, sinceSha: null },
        this.tracked,
        this.reads,
      ).commits(path, extra);
    if (!r.ok) return [];
    return r.out
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => /^[0-9a-f]{40}$/.test(l))
      .reverse();
  }

  private async lastDeletion(path: string): Promise<string | null> {
    return (await this.commits(path, ["--diff-filter=D"])).at(-1) ?? null;
  }

  /** The files a commit added that took a still-existing path's content, when the commit emptied most of it. */
  private async splitInto(path: string): Promise<string[]> {
    const into: string[] = [];
    for (const sha of await this.commits(path)) {
      const before = await this.show(`${sha}^`, path);
      const after = await this.show(sha, path);
      if (before === null || after === null) continue;
      const lines = significantLines(before);
      if (lines.length < MIN_SPLIT_LINES) continue;
      const left = new Set(significantLines(after));
      const removed = lines.filter((l) => !left.has(l)).length;
      if (removed < SPLIT_SHARE * lines.length) continue;
      const source = new Set(lines);
      for (const added of await this.added(sha)) {
        if (!this.tracked.has(added) || added === path) continue;
        const content = await this.show(sha, added);
        if (content !== null && shareFrom(source, content) >= SUCCESSOR_SHARE) into.push(added);
      }
    }
    return [...new Set(into)];
  }

  /** Where a deleted path went in the commit that deleted it: a rename, or added files holding its content. */
  private async successors(sha: string, path: string): Promise<{ strong: string[]; weak: string[] }> {
    const strong: string[] = [];
    const weak: string[] = [];
    // A rename is a successor; a split git also sees as a rename has others, found by content below.
    const renames = await this.run("diff", "-M", "--name-status", "--diff-filter=R", `${sha}^`, sha);
    if (renames.ok)
      for (const line of renames.out.split("\n")) {
        const [status, from, to] = line.split("\t");
        if (status?.startsWith("R") && from === path && to) strong.push(to);
      }
    const before = await this.show(`${sha}^`, path);
    if (before === null) return { strong, weak };
    const source = new Set(significantLines(before));
    for (const added of await this.added(sha)) {
      if (strong.includes(added)) continue;
      const content = await this.show(sha, added);
      if (content === null) continue;
      const share = shareFrom(source, content);
      if (share >= SUCCESSOR_SHARE) strong.push(added);
      else if (share >= CANDIDATE_SHARE) weak.push(added);
    }
    return { strong, weak };
  }

  /** The files a commit added (renames count as added: their content is what matters). */
  private async added(sha: string): Promise<string[]> {
    const r = await this.run("diff", "--no-renames", "--name-only", "--diff-filter=A", `${sha}^`, sha);
    return r.ok ? r.out.split("\n").filter((f) => f.trim() !== "") : [];
  }

  private async show(rev: string, path: string): Promise<string | null> {
    const r = await this.run("show", `${rev}:${path}`);
    return r.ok ? r.out : null;
  }

  private run(...args: string[]): Promise<{ ok: boolean; out: string }> {
    return read(this.git, this.reads, args);
  }
}

/** A git read, done once per set of arguments in `reads`. */
function read(git: Git, reads: GitReads, args: string[]): Promise<{ ok: boolean; out: string }> {
  const key = args.join("\0");
  let r = reads.get(key);
  if (!r) {
    r = git.tryRun(...args);
    reads.set(key, r);
  }
  return r;
}
