import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { ProjectConfig, SealLabel, WorkspaceRef, Workspaces } from "@boros/application";
import {
  type Change,
  type CommitId,
  CommitIdSchema,
  type IntegrationOutcome,
  type StreamId,
} from "@boros/kernel";
import { checkoutAt, restoreLink } from "./checkout.ts";
import { exportTree } from "./export.ts";
import { type Bound, git, gitOutput } from "./git.ts";
import { backOnBranch, REBASE_RETRIES, type Retries, rebaseOn } from "./rebase.ts";

/** Every stream works on its own branch, under this prefix. */
const BRANCH_PREFIX = "boros/";

/** The line that names the run in the message of the commit that sealed it. */
const RUN_TRAILER = "Boros-Run";

/** The line that says who did the work of the commit: the runtime and its model. */
const MODEL_TRAILER = "Boros-Model";

/** What ends each entry when git is asked for a list that a program reads. */
const ENTRY_END = "\0";

/** How git separates the lines added, the lines removed and the path of each file of a change. */
const FIELD_SEPARATOR = "\t";

/**
 * The folder, beside the workspaces, that holds the files of each stream as sealing would commit
 * them. No stream can have this name: the name of a stream starts with a letter or a digit.
 */
const EXPORTS_FOLDER = ".exports";

/** Lock files that git creates in the data of a workspace while it writes. */
const WORKSPACE_LOCKS = ["index.lock", "HEAD.lock"];

/** The start of the line that boros writes in every commit it makes for a stream. */
function ownMark(stream: StreamId): string {
  return `${RUN_TRAILER}: ${stream} `;
}

/**
 * The line that names the seal. The ask makes it different every time the stream asks for a seal,
 * also when the same step and attempt are sealed again after a review sent the work back.
 */
function trailerOf(stream: StreamId, label: SealLabel): string {
  return `${ownMark(stream)}step ${label.step} attempt ${label.attempt} ask ${label.ask}`;
}

function oneLine(text: string): string {
  return text.replaceAll(/\s+/g, " ").trim();
}

/** The message of the commit of a step: its title, the run that did it and, when known, who did the work. */
function messageOf(label: SealLabel, trailer: string): string {
  const madeBy = label.madeBy === undefined ? "" : `\n${MODEL_TRAILER}: ${oneLine(label.madeBy)}`;
  return `${oneLine(label.title)}\n\n${trailer}${madeBy}`;
}

/** Git prints its counts in base ten. */
const DECIMAL = 10;

/** A count of lines as git prints it. A file that is not text has none. */
function countOf(printed: string): number {
  const count = Number.parseInt(printed, DECIMAL);
  return Number.isFinite(count) ? count : 0;
}

/** What git prints in place of a count of lines for a file that is not text. */
const NOT_TEXT = "-";

/** The letter git gives a file that the change brought in. Any other file was there before. */
const ADDED = "A";

/**
 * Reads what `git diff --name-status -z` printed, and answers the files that were there before the
 * change: the ones it changed and the ones it took away.
 */
function thereBefore(nameStatus: string): Set<string> {
  const fields = nameStatus.split(ENTRY_END);
  const before = new Set<string>();
  for (let index = 0; index + 1 < fields.length; index += 2) {
    const path = fields[index + 1];
    if (path !== undefined && path.length > 0 && fields[index] !== ADDED) before.add(path);
  }
  return before;
}

/**
 * Reads what `git diff --numstat -z` printed: for each file the lines added, the lines removed and
 * the path, as it is. A rename is told as one file that went and one that came. A file lost
 * something when lines of it are gone. For a file that is not text git counts no lines, so one that
 * was there before is taken to have lost something: nothing says it did not.
 */
function changeOf(numstat: string, before: ReadonlySet<string>): Change {
  const paths: string[] = [];
  const tookFrom: string[] = [];
  let lines = 0;
  for (const entry of numstat.split(ENTRY_END)) {
    const [added, removed, ...rest] = entry.split(FIELD_SEPARATOR);
    const path = rest.join(FIELD_SEPARATOR);
    if (added === undefined || removed === undefined || path.length === 0) continue;
    paths.push(path);
    lines += countOf(added) + countOf(removed);
    const lost = removed === NOT_TEXT ? before.has(path) : countOf(removed) > 0;
    if (lost) tookFrom.push(path);
  }
  return { paths, lines, tookFrom };
}

/** Git in a workspace, told by boros where the data of the workspace is. */
function inside(checkout: Bound, args: readonly string[]) {
  return git(checkout.workTree, args, checkout);
}

function outputInside(checkout: Bound, args: readonly string[]): Promise<string> {
  return gitOutput(checkout.workTree, args, checkout);
}

async function headOf(checkout: Bound): Promise<CommitId> {
  return CommitIdSchema.parse(await outputInside(checkout, ["rev-parse", "HEAD"]));
}

async function isAncestor(repository: string, ancestor: string, descendant: string): Promise<boolean> {
  return (await git(repository, ["merge-base", "--is-ancestor", ancestor, descendant])).ok;
}

/**
 * Workspaces as git worktrees of the bare repository that boros owns for the project. The trunk is
 * never checked out anywhere: it advances by moving its reference, and only if nobody moved it in
 * the meantime. Every operation may be repeated after a crash and leaves the same result.
 */
export class GitWorkspaces implements Workspaces {
  private readonly workspacesDir: string;
  private readonly retries: Retries;
  /** The last operation on each repository that the others must not overlap. */
  private readonly turns = new Map<string, Promise<unknown>>();

  /**
   * `workspacesDir` is the folder that holds one workspace per stream. `retries` says how a rebase
   * that git could not carry out is tried again.
   */
  constructor(workspacesDir: string, retries: Retries = REBASE_RETRIES) {
    this.workspacesDir = resolve(workspacesDir);
    this.retries = retries;
  }

  private pathOf(stream: StreamId): string {
    return join(this.workspacesDir, stream);
  }

  /**
   * Runs an operation that changes what the workspaces of a repository share: the list of
   * workspaces, or the trunk. Streams work at the same time, and two of these at once would step on
   * each other, so each waits for the one before. Work inside one workspace needs no turn.
   */
  private inTurn<Value>(repository: string, operation: () => Promise<Value>): Promise<Value> {
    const before = this.turns.get(repository) ?? Promise.resolve();
    const mine = before.then(operation, operation);
    this.turns.set(
      repository,
      mine.catch(() => undefined),
    );
    return mine;
  }

  /**
   * Removes the locks that a dead process left behind. One process works on a data folder at a time,
   * so a lock found before an operation starts belongs to nobody.
   */
  private async clearStaleLocks(project: ProjectConfig, checkout: Bound): Promise<void> {
    const locks = [
      ...WORKSPACE_LOCKS.map((name) => join(checkout.gitDir, name)),
      join(project.repository, "packed-refs.lock"),
      join(project.repository, "refs", "heads", `${project.trunk}.lock`),
    ];
    await Promise.all(locks.map((lock) => rm(lock, { force: true })));
  }

  private async create(project: ProjectConfig, stream: StreamId, path: string): Promise<Bound> {
    await rm(path, { recursive: true, force: true });
    await mkdir(this.workspacesDir, { recursive: true });
    await git(project.repository, ["worktree", "prune"]);
    const branch = `${BRANCH_PREFIX}${stream}`;
    const hasBranch = (
      await git(project.repository, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`])
    ).ok;
    const add = hasBranch
      ? ["worktree", "add", "--quiet", path, branch]
      : ["worktree", "add", "--quiet", "-b", branch, path, project.trunk];
    await gitOutput(project.repository, add);
    const created = await checkoutAt(project.repository, path);
    if (!created) throw new Error(`The workspace of the stream ${stream} could not be created at ${path}.`);
    return created;
  }

  /** The workspace of a stream as an existing checkout that nothing holds locked. */
  private async existing(project: ProjectConfig, stream: StreamId): Promise<Bound> {
    const checkout = await checkoutAt(project.repository, this.pathOf(stream));
    if (!checkout) throw new Error(`The workspace of the stream ${stream} is missing.`);
    await this.clearStaleLocks(project, checkout);
    return checkout;
  }

  /** The workspace of a stream, created if it is missing, ready for a run to work in it. */
  private async opened(project: ProjectConfig, stream: StreamId): Promise<Bound> {
    const path = this.pathOf(stream);
    const checkout =
      (await checkoutAt(project.repository, path)) ??
      (await this.inTurn(project.repository, () => this.create(project, stream, path)));
    await this.clearStaleLocks(project, checkout);
    await restoreLink(checkout);
    // A rebase that a dead process left half done. Nothing to abort is the usual case.
    await inside(checkout, ["rebase", "--abort"]);
    return checkout;
  }

  async prepare(project: ProjectConfig, stream: StreamId): Promise<WorkspaceRef> {
    const checkout = await this.opened(project, stream);
    await outputInside(checkout, ["reset", "--hard", "--quiet", "HEAD"]);
    // Twice forced: a repository that a run created inside the workspace goes too.
    await outputInside(checkout, ["clean", "-ffd", "--quiet"]);
    return { stream, path: checkout.workTree };
  }

  async reopen(project: ProjectConfig, stream: StreamId): Promise<WorkspaceRef> {
    const checkout = await this.opened(project, stream);
    return { stream, path: checkout.workTree };
  }

  async locate(project: ProjectConfig, stream: StreamId): Promise<WorkspaceRef> {
    const path = this.pathOf(stream);
    if (!(await checkoutAt(project.repository, path))) {
      throw new Error(`The workspace of the stream ${stream} is missing.`);
    }
    return { stream, path };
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
    const fork = await outputInside(checkout, ["merge-base", "HEAD", project.trunk]);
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
    const trailer = trailerOf(stream, label);
    const lastMessage = await outputInside(checkout, ["log", "-1", "--format=%B"]);
    if (lastMessage.split("\n").includes(trailer)) return headOf(checkout);
    // A step ends in one commit, which boros makes. The branch goes back to where the step began,
    // with the work kept: a commit that the run made by itself is folded in, and so is the commit
    // of this same step from before a review sent the work back.
    const base = await this.baseOf(checkout, project, stream, label.step);
    await outputInside(checkout, ["reset", "--soft", "--quiet", base]);
    await outputInside(checkout, ["add", "--all"]);
    const nothingToCommit = (await inside(checkout, ["diff", "--cached", "--quiet"])).ok;
    if (!nothingToCommit) {
      await outputInside(checkout, ["commit", "--quiet", "--message", messageOf(label, trailer)]);
    }
    return headOf(checkout);
  }

  async export(project: ProjectConfig, stream: StreamId): Promise<string> {
    const checkout = await this.existing(project, stream);
    const into = join(this.workspacesDir, EXPORTS_FOLDER, stream);
    await exportTree(checkout, into);
    return into;
  }

  async changes(project: ProjectConfig, _stream: StreamId, head: CommitId): Promise<Change> {
    // Three dots: what the commit changed since its branch left the trunk, whatever the trunk did since.
    const range = `${project.trunk}...${head}`;
    const plain = ["-z", "--no-renames", "--no-ext-diff", "--no-textconv", range];
    const counted = await gitOutput(project.repository, ["diff", "--numstat", ...plain]);
    const named = await gitOutput(project.repository, ["diff", "--name-status", ...plain]);
    return changeOf(counted, thereBefore(named));
  }

  integrate(project: ProjectConfig, stream: StreamId, verified: CommitId): Promise<IntegrationOutcome> {
    return this.inTurn(project.repository, () => this.integrateInTurn(project, stream, verified));
  }

  private async integrateInTurn(
    project: ProjectConfig,
    stream: StreamId,
    verified: CommitId,
  ): Promise<IntegrationOutcome> {
    const checkout = await this.existing(project, stream);
    const branch = `${BRANCH_PREFIX}${stream}`;
    // A rebase that a dead process left half done, or done and off its branch, would make every
    // later step fail or speak of a commit that the branch does not have.
    await backOnBranch(checkout, branch);
    const trunkRef = `refs/heads/${project.trunk}`;
    const head = await headOf(checkout);
    const trunk = await gitOutput(project.repository, ["rev-parse", trunkRef]);
    if (await isAncestor(project.repository, head, trunk)) return { kind: "merged", commit: head };
    // The branch moved after it was verified, as when a process died right after a rebase.
    // What is there now did not pass the gates, so it goes back to them instead of into the trunk.
    if (head !== verified) return { kind: "rebased", head };
    if (await isAncestor(project.repository, trunk, head)) {
      // Moves the trunk only if it is still where it was read. Otherwise someone else got in first.
      const advanced = await git(project.repository, ["update-ref", trunkRef, head, trunk]);
      if (advanced.ok) return { kind: "merged", commit: head };
    }
    const outcome = await rebaseOn(checkout, branch, project.trunk, this.retries);
    return outcome === "conflict" ? { kind: "conflict" } : { kind: "rebased", head: await headOf(checkout) };
  }
}
