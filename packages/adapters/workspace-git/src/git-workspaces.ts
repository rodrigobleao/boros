import { existsSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { ProjectConfig, SealLabel, WorkspaceRef, Workspaces } from "@boros/application";
import { type CommitId, CommitIdSchema, type IntegrationOutcome, type StreamId } from "@boros/kernel";
import { git, gitOutput } from "./git.ts";

/** Every stream works on its own branch, under this prefix. */
const BRANCH_PREFIX = "boros/";

/** The line that names the run in the message of the commit that sealed it. */
const RUN_TRAILER = "Boros-Run";

/** Lock files that git creates in the folder of a worktree while it writes. */
const WORKSPACE_LOCKS = ["index.lock", "HEAD.lock"];

function trailerOf(stream: StreamId, label: SealLabel): string {
  return `${RUN_TRAILER}: ${stream} step ${label.step} attempt ${label.attempt}`;
}

async function headOf(path: string): Promise<CommitId> {
  return CommitIdSchema.parse(await gitOutput(path, ["rev-parse", "HEAD"]));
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

  /** `workspacesDir` is the folder that holds one workspace per stream. */
  constructor(workspacesDir: string) {
    this.workspacesDir = resolve(workspacesDir);
  }

  private pathOf(stream: StreamId): string {
    return join(this.workspacesDir, stream);
  }

  /** Whether the folder is a checkout that git can work in. A folder left half created is not. */
  private async isWorkspace(path: string): Promise<boolean> {
    return existsSync(path) && (await git(path, ["rev-parse", "--is-inside-work-tree"])).ok;
  }

  /**
   * Removes the locks that a dead process left behind. One process works on a data folder at a time,
   * so a lock found before an operation starts belongs to nobody.
   */
  private async clearStaleLocks(project: ProjectConfig, path: string): Promise<void> {
    const gitDir = await gitOutput(path, ["rev-parse", "--absolute-git-dir"]);
    const locks = [
      ...WORKSPACE_LOCKS.map((name) => join(gitDir, name)),
      join(project.repository, "packed-refs.lock"),
      join(project.repository, "refs", "heads", `${project.trunk}.lock`),
    ];
    await Promise.all(locks.map((lock) => rm(lock, { force: true })));
  }

  /** The workspace of a stream, ready for an operation: it exists and nothing is left locked. */
  private async open(project: ProjectConfig, stream: StreamId): Promise<string> {
    const { path } = await this.locate(project, stream);
    await this.clearStaleLocks(project, path);
    return path;
  }

  private async create(project: ProjectConfig, stream: StreamId, path: string): Promise<void> {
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
  }

  async prepare(project: ProjectConfig, stream: StreamId): Promise<WorkspaceRef> {
    const path = this.pathOf(stream);
    if (!(await this.isWorkspace(path))) await this.create(project, stream, path);
    await this.clearStaleLocks(project, path);
    // A rebase that a dead process left half done. Nothing to abort is the usual case.
    await git(path, ["rebase", "--abort"]);
    await gitOutput(path, ["reset", "--hard", "--quiet", "HEAD"]);
    await gitOutput(path, ["clean", "-fd", "--quiet"]);
    return { stream, path };
  }

  async locate(_project: ProjectConfig, stream: StreamId): Promise<WorkspaceRef> {
    const path = this.pathOf(stream);
    if (!(await this.isWorkspace(path))) throw new Error(`The workspace of the stream ${stream} is missing.`);
    return { stream, path };
  }

  async seal(project: ProjectConfig, stream: StreamId, label: SealLabel): Promise<CommitId> {
    const path = await this.open(project, stream);
    const trailer = trailerOf(stream, label);
    const lastMessage = await gitOutput(path, ["log", "-1", "--format=%B"]);
    const alreadySealed = lastMessage.split("\n").includes(trailer);
    if (!alreadySealed) {
      await gitOutput(path, ["add", "--all"]);
      const nothingToCommit = (await git(path, ["diff", "--cached", "--quiet"])).ok;
      const title = label.title.replaceAll(/\s+/g, " ").trim();
      if (!nothingToCommit)
        await gitOutput(path, ["commit", "--quiet", "--message", `${title}\n\n${trailer}`]);
    }
    return headOf(path);
  }

  async integrate(project: ProjectConfig, stream: StreamId, verified: CommitId): Promise<IntegrationOutcome> {
    const path = await this.open(project, stream);
    // A rebase that a dead process left half done would make every later step fail.
    await git(path, ["rebase", "--abort"]);
    const trunkRef = `refs/heads/${project.trunk}`;
    const head = await headOf(path);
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
    return this.rebase(path, project.trunk);
  }

  private async rebase(path: string, trunk: string): Promise<IntegrationOutcome> {
    const rebased = await git(path, ["rebase", "--quiet", trunk]);
    if (rebased.ok) return { kind: "rebased", head: await headOf(path) };
    await git(path, ["rebase", "--abort"]);
    return { kind: "conflict" };
  }
}
