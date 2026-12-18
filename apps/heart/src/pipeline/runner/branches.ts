import { existsSync, mkdirSync, readdirSync, realpathSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { branchName, type Card, type Project } from "@boros/shared";
import { brokenWorktree, Git, keptRef, restedWorktree, setWorktreeAside } from "../../git";
import { worktreeFolder } from "../../provisioning/worktrees";
import type { FangReport } from "../../sessions/protocol";
import {
  abortRebase,
  type BlockCause,
  cardStart,
  findCardBranch,
  finishRebase,
  integrateOnto,
  regenerateLockfiles,
  restoreKept,
  unusedBranch,
} from "../recovery";
import { type CheckpointReason, checkpointMessage, checkpointReasonText } from "../resume";
import type { CardRunner } from "../runner";
import {
  ciLogKey,
  errorText,
  findPullRequest,
  type Outcome,
  Retry,
  type RetryFrom,
  SavedPullRequest,
  STOPPED,
} from "./support";
import { PreTurnStall } from "./turns";

/**
 * Files earlier runs added on the card's branch that this run deleted (boros#1299): added between the branch's fork from
 * `work` and `startSha` (where this run started), and deleted from `startSha` to HEAD (a move is not a deletion). A file
 * the card's text names (its path or its file name) is one the card says to delete, and `allowed` ones are left out
 * (files the heart itself restored to a sibling piece). Throws on a git failure.
 */
export async function deletedBranchWork(
  git: Git,
  startSha: string,
  work: string,
  card: Pick<Card, "title" | "description" | "acceptance">,
  allowed: ReadonlySet<string> = new Set(),
): Promise<string[]> {
  const fork = await git.tryRun("merge-base", startSha, work);
  if (!fork.ok || fork.out === startSha) return [];
  const lines = (out: string): string[] => (out ? out.split("\n").filter((l) => l !== "") : []);
  const added = new Set(
    lines(await git.run("diff", "--name-only", "--no-renames", "--diff-filter=A", fork.out, startSha)),
  );
  if (added.size === 0) return [];
  const deleted = deletedPaths(await git.run("diff", "--name-status", "-M", startSha, "HEAD"));
  const text = [card.title, card.description ?? "", ...card.acceptance].join("\n");
  return deleted.filter(
    (f) => added.has(f) && !allowed.has(f) && !text.includes(f) && !text.includes(basename(f)),
  );
}

/** The paths `git diff --name-status` shows deleted (D), renames left out. */
function deletedPaths(nameStatus: string): string[] {
  return nameStatus
    .split("\n")
    .map((l) => l.split("\t"))
    .filter(([status, path]) => status === "D" && path !== undefined)
    .map(([, path]) => path ?? "");
}

/** Card branches, worktrees, pull requests and retries. */
export class RunnerBranches {
  /**
   * Record that a blocked card is to run again from its branch, with why it was blocked and why it is retried, and
   * say so on its issue. The caller puts the card back in Ready.
   *
   * `from: "scratch"` is the only way a card starts over (FIX-63): its open pull requests are closed with a comment,
   * their branch is kept, and the next run starts a new branch from the default branch.
   */
  async prepareRetry(
    this: CardRunner,
    project: Project,
    card: Card,
    reason: string,
    from: RetryFrom = "branch",
    auto?: { cause: BlockCause; blocked: string },
  ): Promise<{ branch: string; found: boolean; closed: number[] }> {
    const repo = project.repos.find((r) => r.name === card.repo);
    if (!repo) throw new Error(`card ${card.id} targets unknown repo "${card.repo}"`);
    const git = new Git(repo.path);
    // The run's bounded preparation refreshes origin after a preparation stall.
    if (auto?.cause !== "stalled" && (await git.tryRun("remote", "get-url", "origin")).ok)
      await git.tryRun("fetch", "--prune", "origin");
    if (from === "scratch") return this.prepareScratch(project, card, git, reason);
    const branch = this.branchOf(project.slug, card);
    const found = (await findCardBranch(git, branch)).ref !== null;
    const blocked = auto?.blocked ?? this.blockedWhy(project.slug, card.id);
    const where = found
      ? `It continues on branch \`${branch}\`, keeping its work.`
      : `Branch \`${branch}\` no longer exists: it starts again from the default branch.`;
    await this.d.backend.comment(
      project,
      card,
      `### boros retries this card\n\n${reason}\n\n${where}\n\n**It was blocked because:** ${auto ? `(\`${auto.cause}\`) ` : ""}${blocked}`,
    );
    const previousCause = this.retryOf(project.slug, card.id)?.cause;
    const cause = auto?.cause === "stalled" ? (previousCause ?? auto.cause) : auto?.cause;
    this.saveRetry(project.slug, card.id, { reason, blocked, found, branch, cause });
    return { branch, found, closed: [] };
  }

  /** Restart a card from scratch: close its pull requests with a comment and record a new branch for its next run. */
  async prepareScratch(
    this: CardRunner,
    project: Project,
    card: Card,
    git: Git,
    reason: string,
  ): Promise<{ branch: string; found: boolean; closed: number[] }> {
    const old = this.branchOf(project.slug, card);
    const branch = await unusedBranch(git, branchName(card));
    const blocked = this.blockedWhy(project.slug, card.id);
    const closed = await this.d.backend.closePullRequests(
      project,
      card,
      `Closed: card ${card.id} restarts from scratch on branch \`${branch}\`, as asked: ${reason}\n\nThis branch is kept with its work.`,
    );
    this.d.db.kvSet(`pr:${project.slug}/${card.id}`, "");
    // The discarded work's failing CI log says nothing about the new branch.
    this.d.db.kvSet(ciLogKey(project.slug, card.id), "");
    const prs =
      closed.length > 0 ? `Closed its pull request(s) ${closed.map((n) => `#${n}`).join(", ")}; ` : "";
    await this.d.backend.comment(
      project,
      card,
      `### boros restarts this card from scratch\n\n${reason}\n\n${prs}branch \`${old}\` is kept. The next run starts branch \`${branch}\` from the default branch.\n\n**It was blocked because:** ${blocked}`,
    );
    this.saveRetry(project.slug, card.id, { reason, blocked, found: false, branch, scratch: true });
    return { branch, found: false, closed };
  }

  /**
   * Right before the heart's process ends on purpose (a self-update, SIGTERM, SIGINT): commit the card's work on its
   * branch (`wip(<ID>): checkpoint before <reason>`, only when the worktree has changes) and store its checkpoint: the
   * branch's head, the fang's runtime session and why. After the restart the card stays in progress and resumes that
   * session in the same worktree (HEART-22). The checkpoint is stored even when the commit fails, then the error is
   * thrown: the next run finds the uncommitted work in the worktree.
   */
  async checkpoint(this: CardRunner, project: Project, card: Card, reason: CheckpointReason): Promise<void> {
    const worktree = join(this.d.worktreesDir, project.slug, worktreeFolder(card.id));
    // Its agents resume after the restart, told why it happened.
    this.resumable.setReason(project.slug, card.id, checkpointReasonText(reason));
    const fang = this.active.get(`${project.slug}/${card.id}`)?.fang ?? null;
    let headSha: string | null = null;
    try {
      // A broken worktree is left as it is: the next run sets it aside with its files.
      if (existsSync(worktree) && !brokenWorktree(worktree)) {
        await this.keepWork(worktree, checkpointMessage(card.id, reason));
        headSha = await new Git(worktree).head();
      }
    } finally {
      this.checkpoints.save(project.slug, card.id, {
        headSha,
        session: fang,
        runtimeSessionId: fang ? this.runtimeSessionOf(fang) : null,
        cwd: worktree,
        reason,
        question: fang ? (this.questions.get(fang) ?? null) : null,
        at: this.clock().toISOString(),
      });
    }
  }

  /** The heart's id of the card's latest fang session, or null when it never had one. */
  lastFangSession(this: CardRunner, project: string, cardId: string): string | null {
    return (
      this.d.db.get<{ id: string }>(
        "SELECT id FROM sessions WHERE project = ? AND card_id = ? AND kind = 'fang' ORDER BY started_at DESC, rowid DESC LIMIT 1",
        project,
        cardId,
      )?.id ?? null
    );
  }

  /** The runtime's id of one of the heart's sessions: live, or as stored when it was first reported. */
  runtimeSessionOf(this: CardRunner, session: string): string | null {
    const live = this.d.sessions.runtimeSessionId(session);
    if (live) return live;
    return (
      this.d.db.get<{ runtime_session_id: string | null }>(
        "SELECT runtime_session_id FROM sessions WHERE id = ?",
        session,
      )?.runtime_session_id ?? null
    );
  }

  isRetry(this: CardRunner, project: string, cardId: string): boolean {
    return this.retryOf(project, cardId) !== null;
  }

  retryOf(this: CardRunner, project: string, cardId: string): Retry | null {
    const value = this.d.db.kvGet(`retry:${project}/${cardId}`);
    return value ? Retry.parse(JSON.parse(value)) : null;
  }

  saveRetry(this: CardRunner, project: string, cardId: string, retry: Retry | null): void {
    this.d.db.kvSet(`retry:${project}/${cardId}`, retry ? JSON.stringify(retry) : "");
  }

  /**
   * The branch of the card's latest run, which a retry continues on. It is named after the title the card had when
   * the branch was started, so it is read back rather than derived again: the title may have changed since.
   */
  branchOf(this: CardRunner, project: string, card: Card): string {
    const retry = this.retryOf(project, card.id)?.branch;
    if (retry) return retry;
    const run = this.d.db.kvGet(`branch:${project}/${card.id}`);
    if (run) return run;
    // Runs from before the branch was recorded: their pull request names it.
    const pr = this.d.db.kvGet(`pr:${project}/${card.id}`);
    return pr ? SavedPullRequest.parse(JSON.parse(pr)).branch : branchName(card);
  }

  blockedWhy(this: CardRunner, project: string, cardId: string): string {
    const last = this.d.db.get<{ text: string }>(
      `SELECT m.text FROM messages m JOIN sessions s ON s.id = m.session_id
       WHERE s.project = ? AND s.card_id = ? AND m.role = 'system' AND m.text LIKE ?
       ORDER BY m.at DESC, m.rowid DESC LIMIT 1`,
      project,
      cardId,
      `${STOPPED}%`,
    );
    return last ? last.text.slice(STOPPED.length) : "no reason was recorded.";
  }

  /**
   * Whether the card's last run was cut short (the heart was killed): it left its worktree in use, or the next run was
   * killed too while reopening it (`interrupted:`). A run that ends removes its worktree or rests it.
   */
  interrupted(this: CardRunner, project: string, cardId: string): boolean {
    const worktree = join(this.d.worktreesDir, project, worktreeFolder(cardId));
    if (existsSync(worktree) && !restedWorktree(worktree)) return true;
    if (this.checkpoints.has(project, cardId)) return true;
    return Boolean(this.d.db.kvGet(`interrupted:${project}/${cardId}`));
  }

  /** The fang session a checkpoint stored for the card's run in this worktree, to resume; null without one. */
  checkpointed(
    this: CardRunner,
    project: string,
    cardId: string,
    worktree: string,
  ): { session: string; runtimeSessionId: string } | null {
    const c = this.checkpoints.get(project, cardId);
    if (!c?.session || !c.runtimeSessionId || c.cwd !== worktree) return null;
    return { session: c.session, runtimeSessionId: c.runtimeSessionId };
  }

  /**
   * The branch a run works on. A retry keeps the name of the earlier work; any other run also keeps it while that
   * branch exists on the remote (it holds the card's pull request) or was left by an interrupted run, and otherwise
   * names its branch after the current title. Reads the refs last fetched.
   */
  async runBranch(this: CardRunner, project: string, card: Card, git: Git): Promise<string> {
    const earlier = this.branchOf(project, card);
    if (this.isRetry(project, card.id)) return earlier;
    const { ref, remote } = await findCardBranch(git, earlier);
    const keep =
      remote !== null ||
      (ref !== null && (this.interrupted(project, card.id) || this.holdsWork(project, card.id, earlier)));
    return keep ? earlier : branchName(card);
  }

  /**
   * The card's worktree. A run continues on the card's existing branch whenever that branch is on the remote (its
   * pull request is never overwritten, FIX-63), the card is retried or its last run was interrupted (its branch may
   * hold the only copy of its work); otherwise it starts the branch from the default branch. Only a restart from scratch (a retry `scratch`) starts over, on a new branch. A retry whose branch is
   * gone says so on the issue. The worktree an earlier run left is switched to the branch in place, keeping its
   * installed dependencies (HEART-111). Reads the refs last fetched.
   */
  async openWorktree(
    this: CardRunner,
    project: Project,
    card: Card,
    git: Git,
    worktree: string,
    branch: string,
    base: string,
    signal?: AbortSignal,
  ): Promise<{ resumed: boolean; remote: string | null; scratch: boolean; interrupted: boolean }> {
    const retry = this.retryOf(project.slug, card.id);
    const scratch = retry?.scratch === true;
    const interrupted = this.interrupted(project.slug, card.id);
    // Recorded before the leftover worktree goes: a kill before the new one is added must not lose this.
    const marker = `interrupted:${project.slug}/${card.id}`;
    if (interrupted) this.d.db.kvSet(marker, "1");
    // A run cut short by a restart leaves its work uncommitted: keep it before anything touches the worktree. One
    // git cannot read is set aside or removed, and made again.
    const message = `wip(${card.id}): kept before ${retry ? "a retry" : "a new run"}`;
    const reusable = await git.ownsWorktree(worktree);
    signal?.throwIfAborted();
    const kept = reusable
      ? await this.keepOrReport(project, card, worktree, message, signal)
      : await this.releaseWorktree(project, card, git, worktree, message, signal);
    signal?.throwIfAborted();
    if (!kept) throw new Error(`The work in ${worktree} could not be kept, so it is not removed`);
    // An interrupted run keeps a branch that was never pushed, like a retry.
    // Nor is a branch holding the work of a run that ended blocked ever started over, however the card came back.
    await this.freeBranch(project, card, git, worktree, branch, signal);
    signal?.throwIfAborted();
    const holds = retry !== null || interrupted || this.holdsWork(project.slug, card.id, branch);
    const start = await cardStart(git, branch, { retry: holds, fresh: scratch });
    signal?.throwIfAborted();
    if (start.kind === "resume") {
      const from = start.ref.startsWith("refs/remotes/") ? start.ref : null;
      await this.checkOutCard(card, git, worktree, reusable, { branch, from }, signal);
      signal?.throwIfAborted();
      this.d.db.kvSet(marker, "");
      // Plain uncommitted work whose commit failed comes back at once; a resolution waits for the rebase.
      const wt = new Git(worktree);
      if ((await wt.readKept(branch))?.op === null) {
        await restoreKept(wt, branch);
        await wt.retireKept(branch);
      }
      return { resumed: true, remote: start.remote, scratch: false, interrupted };
    }
    if (retry?.found) {
      await this.d.backend.comment(
        project,
        card,
        `### boros retries this card from the default branch\n\nBranch \`${branch}\` no longer exists.`,
      );
      signal?.throwIfAborted();
      this.saveRetry(project.slug, card.id, { ...retry, found: false });
    }
    await this.checkOutCard(card, git, worktree, reusable, { branch, base }, signal);
    signal?.throwIfAborted();
    this.d.db.kvSet(marker, "");
    // The new branch exists now: a later restart continues on it.
    if (retry && scratch) this.saveRetry(project.slug, card.id, { ...retry, scratch: false });
    return { resumed: false, remote: null, scratch, interrupted };
  }

  /**
   * Free `branch` from any other worktree that has it checked out, since git lets one worktree hold a branch. A
   * worktree of this card left under an older folder name (an alias) is kept and removed; the work in it is not lost.
   * One a running card, a live session or anything else uses is left untouched and the start fails naming it.
   */
  async freeBranch(
    this: CardRunner,
    project: Project,
    card: Card,
    git: Git,
    worktree: string,
    branch: string,
    signal?: AbortSignal,
  ): Promise<void> {
    // Git reports real paths; the folders boros made may be named through a link.
    const real = (path: string): string => {
      try {
        return realpathSync(path);
      } catch {
        return resolve(path);
      }
    };
    const mine = join(real(dirname(worktree)), basename(worktree));
    const root = real(join(this.d.worktreesDir, project.slug));
    for (const holder of await git.worktreesHolding(branch)) {
      if (resolve(holder) === mine) continue;
      const name = basename(holder);
      const older =
        real(dirname(holder)) === root &&
        !this.active.has(`${project.slug}/${name}`) &&
        this.d.db.get<{ id: string }>(
          "SELECT id FROM card_aliases WHERE project = ? AND alias = ? AND id = ?",
          project.slug,
          name,
          card.id,
        ) !== undefined;
      if (!older)
        throw new Error(`Branch ${branch} is checked out in ${holder}, which is in use: it is left as it is`);
      const message = `wip(${card.id}): kept before moving to its new worktree`;
      if (!(await this.keepOrReport(project, card, holder, message, signal)))
        throw new Error(`The work in ${holder} could not be kept, so it is not removed`);
      await git.removeWorktree(holder);
    }
  }

  /**
   * Check the card's branch out: in the worktree it left when that works, otherwise in a new one. `from` moves the
   * branch to the remote's before it is checked out; `base` starts the branch anew from there.
   */
  async checkOutCard(
    this: CardRunner,
    card: Card,
    git: Git,
    worktree: string,
    reusable: boolean,
    to: { branch: string; from: string | null } | { branch: string; base: string },
    signal?: AbortSignal,
  ): Promise<void> {
    const move = async () => {
      if ("from" in to && to.from !== null) await git.run("branch", "--no-track", "-f", to.branch, to.from);
    };
    if (reusable) {
      try {
        const wt = new Git(worktree);
        await wt.detach();
        await move();
        await wt.switchTo(to.branch, "base" in to ? to.base : null);
        return;
      } catch (e) {
        signal?.throwIfAborted();
        // Its work is kept already, so a worktree that cannot be switched (a stale lock, say) is made again.
        this.d.notify(
          "heart.problem",
          `Could not reuse ${card.id}'s worktree`,
          `${worktree} is made again: ${errorText(e)}`.slice(0, 500),
        );
        await git.removeWorktree(worktree);
      }
    }
    if ("base" in to) return git.addWorktree(worktree, to.branch, to.base);
    await move();
    mkdirSync(dirname(worktree), { recursive: true });
    await git.run("worktree", "add", worktree, to.branch);
  }

  /**
   * End a run's use of its worktree: its work is kept and the folder stays for the card's next run, which reuses its
   * installed dependencies (HEART-111). One whose work cannot be kept is left exactly as it is.
   */
  async restWorktree(
    this: CardRunner,
    project: Project,
    card: Card,
    git: Git,
    worktree: string,
    message: string,
  ): Promise<void> {
    if (!(await this.keepOrReport(project, card, worktree, message))) return;
    if (!(await git.ownsWorktree(worktree))) return git.removeWorktree(worktree);
    try {
      await new Git(worktree).rest();
    } catch (e) {
      this.d.notify(
        "heart.problem",
        `Could not keep ${card.id}'s worktree for its next run`,
        `${worktree} is removed, its work kept: ${errorText(e)}`.slice(0, 500),
      );
      await git.removeWorktree(worktree);
    }
  }

  /**
   * The card's pull request: the one saved for its branch while it is open or can be opened again, otherwise a new
   * one.
   */
  async pullRequest(
    this: CardRunner,
    project: Project,
    card: Card,
    git: Git,
    resumed: { remote: string | null },
    open: { branch: string; base: string; title: string; body: string },
    signal?: AbortSignal,
  ): Promise<{ number: number; url: string }> {
    const key = `pr:${project.slug}/${card.id}`;
    const saved = this.d.db.kvGet(key);
    const known = saved ? SavedPullRequest.parse(JSON.parse(saved)) : null;
    let replaced: number | null = null;
    if (known?.branch === open.branch) {
      const state = await this.d.backend.pullRequestState(project, card, known.number);
      signal?.throwIfAborted();
      const usable =
        state === "open" ||
        (state === "closed" && (await this.d.backend.reopenPullRequest(project, card, known.number)));
      if (usable) return { number: known.number, url: known.url };
      signal?.throwIfAborted();
      replaced = known.number;
    }
    let pr: { number: number; url: string };
    try {
      pr = await this.d.backend.openPullRequest(project, card, open.branch, open.base, open.title, open.body);
    } catch (e) {
      // A pull request opened before the heart recorded them: find it by the commit the branch had.
      if (!resumed.remote || !/already exists/i.test(e instanceof Error ? e.message : String(e))) throw e;
      // The push has moved the pull request's head to the new commit; GitHub may not show that yet.
      const pushed = await git.run("rev-parse", `refs/heads/${open.branch}`);
      const number = await findPullRequest(git, pushed, resumed.remote);
      const repo = project.repos.find((r) => r.name === card.repo);
      if (number === null || !repo) throw e;
      pr = { number, url: `https://github.com/${repo.github}/pull/${number}` };
    }
    signal?.throwIfAborted();
    this.d.db.kvSet(key, JSON.stringify({ branch: open.branch, number: pr.number, url: pr.url }));
    if (replaced !== null)
      await this.d.backend.comment(
        project,
        card,
        `### boros opened a new pull request\n\nPull request #${replaced} was merged or cannot be reopened: #${pr.number} replaces it, from the same branch \`${open.branch}\`.`,
      );
    return pr;
  }

  /** The pull request saved for the card's branch, when it is already merged. */
  async mergedPullRequest(this: CardRunner, project: Project, card: Card): Promise<SavedPullRequest | null> {
    const saved = this.d.db.kvGet(`pr:${project.slug}/${card.id}`);
    const known = saved ? SavedPullRequest.parse(JSON.parse(saved)) : null;
    if (!known || known.branch !== this.branchOf(project.slug, card)) return null;
    const state = await this.d.backend.pullRequestState(project, card, known.number);
    return state === "merged" ? known : null;
  }

  /** Mark a card done whose pull request merged without the run that opened it recording so. */
  async finishMerged(
    this: CardRunner,
    project: Project,
    card: Card,
    repoPath: string,
    pr: SavedPullRequest,
  ): Promise<Outcome> {
    await this.d.backend.comment(
      project,
      card,
      `### boros marks this card done\n\nPull request #${pr.number} is already merged: ${pr.url}\n\nThe card does not run again.`,
    );
    this.d.recordMerge(project, card, repoPath, false);
    await this.d.setCardStatus(project, card, "done");
    this.saveRetry(project.slug, card.id, null);
    this.forgetApproval(project.slug, card.id);
    // The heart may have leased the card's scope when it launched this run.
    this.d.db.run("DELETE FROM leases WHERE project = ? AND card_id = ?", project.slug, card.id);
    this.d.notify("card.finished", `${card.id} merged`, card.title, `/p/${project.slug}`);
    this.d.merged?.(project, card);
    return "merged";
  }

  /** Keep whatever is uncommitted in a worktree, on the card's branch or its kept ref (see Git.keepWork). */
  async keepWork(this: CardRunner, worktree: string, message: string, branch?: string): Promise<boolean> {
    return new Git(worktree).keepWork(message, branch);
  }

  /** Keep the card's work; false when it cannot be kept, which is reported with the card and the path. */
  async keepOrReport(
    this: CardRunner,
    project: Project,
    card: Card,
    worktree: string,
    message: string,
    signal?: AbortSignal,
  ): Promise<boolean> {
    try {
      if (brokenWorktree(worktree)) await this.salvage(project, card, worktree);
      // An empty folder holds no work, and is no worktree git could read.
      else if (existsSync(worktree) && readdirSync(worktree).length > 0)
        await this.keepWork(worktree, message, this.branchOf(project.slug, card));
      return true;
    } catch (e) {
      signal?.throwIfAborted();
      this.d.notify(
        "heart.problem",
        `Could not keep ${card.id}'s work`,
        `Its worktree ${worktree} is not removed: ${errorText(e)}`.slice(0, 500),
      );
      return false;
    }
  }

  /**
   * Keep the files of a worktree whose repository is gone (FIX-130) in a salvage folder beside the worktrees, and
   * name it on the card's issue. The next worktree is made from the card's branch.
   */
  async salvage(this: CardRunner, project: Project, card: Card, worktree: string): Promise<void> {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const folder = join(dirname(this.d.worktreesDir), "salvage", project.slug, `${card.id}-${stamp}`);
    setWorktreeAside(worktree, folder);
    const branch = this.branchOf(project.slug, card);
    const body = `### boros set a broken worktree aside\n\nThe card's worktree pointed to a repository that is not there. Its files, committed or not (without \`node_modules\`), are kept in \`${folder}\`. The card's worktree is made again from branch \`${branch}\`.`;
    // The files are safe by now: a comment that fails must not stop the card.
    await this.d.backend
      .comment(project, card, body)
      .catch((e: unknown) =>
        this.d.notify("heart.problem", `Could not comment on ${card.id}`, `${folder}: ${errorText(e)}`),
      );
  }

  /** Remove a card's worktree once its work is kept. False: it could not be, and the worktree stays. */
  async releaseWorktree(
    this: CardRunner,
    project: Project,
    card: Card,
    git: Git,
    worktree: string,
    message: string,
    signal?: AbortSignal,
  ): Promise<boolean> {
    if (!(await this.keepOrReport(project, card, worktree, message, signal))) return false;
    await git.removeWorktree(worktree);
    return true;
  }

  /** Keep a stopped card's work and say where it is, for the issue and the notification. */
  async keepStopped(
    this: CardRunner,
    project: Project,
    card: Card,
    worktree: string,
    message: string,
  ): Promise<string> {
    const branch = this.branchOf(project.slug, card);
    this.d.db.kvSet(`kept:${project.slug}/${card.id}`, branch);
    if (!(await this.keepOrReport(project, card, worktree, message)))
      return `Unfinished work could not be kept on a branch: it stays in \`${worktree}\`.`;
    const repo = project.repos.find((r) => r.name === card.repo);
    if (!repo) return "";
    const git = new Git(repo.path);
    const places: string[] = [];
    if ((await findCardBranch(git, branch)).ref !== null) places.push(`branch \`${branch}\``);
    if (await git.readKept(branch)) places.push(`ref \`${keptRef(branch)}\``);
    return places.length > 0 ? `Unfinished work was kept on ${places.join(" and ")}.` : "";
  }

  /** Whether the branch holds the work of a run of this card that ended before finishing. */
  holdsWork(this: CardRunner, project: string, cardId: string, branch: string): boolean {
    return this.d.db.kvGet(`kept:${project}/${cardId}`) === branch;
  }

  /**
   * Bring a retried card's branch onto the current default branch. Conflicts the rebase leaves are resolved by the
   * fang following the conflict protocol; the heart then finishes the rebase. `report` is the fang's resolution, null
   * when there was nothing to resolve.
   */
  async rebaseRetry(
    this: CardRunner,
    project: Project,
    card: Card,
    sessionId: string,
    worktree: string,
    base: string,
    defaultBranch: string,
    /** The conflict protocol goes with the conflicts: the fang's instructions do not hold it (early integration). */
    withProtocol = false,
  ): Promise<
    | { kind: "rebased"; moved: boolean; report: FangReport | null }
    | { kind: "stopped"; why: string }
    | { kind: "cancelled" }
  > {
    const wt = new Git(worktree);
    const prepare = <T>(step: string, go: (signal?: AbortSignal) => Promise<T>) =>
      this.prepareTurn(project, card, step, go);
    const branch = this.branchOf(project.slug, card);
    // Leaving a stopped rebase drops what was resolved in it: keep that first, or leave it where it is.
    const abort = () =>
      prepare("setting aside the unfinished rebase", async (signal) => {
        const message = `wip(${card.id}): kept before the rebase was left`;
        if (await this.keepOrReport(project, card, worktree, message, signal)) await abortRebase(wt);
      });
    // The rebase is complete: what was kept for it has been given back.
    const rebased = async (report: FangReport | null, moved = true) => {
      await prepare("retiring the saved rebase work", () => wt.retireKept(branch));
      return { kind: "rebased" as const, moved, report };
    };
    let step: { moved: boolean; conflicts: string[] };
    try {
      // New migrations are renumbered like at merge, so a branch that sits on the default branch is the one that merges.
      step = await prepare("rebasing the retry branch", () =>
        integrateOnto(wt, worktree, base, `${card.type}(${card.id}): ${card.title}`),
      );
    } catch (e) {
      if (e instanceof PreTurnStall) throw e;
      return { kind: "stopped", why: `Rebasing onto ${defaultBranch} failed: ${errorText(e)}` };
    }
    // The merge history counts the rebases a card needed and the files they conflicted on (HEART-163).
    if (step.moved) this.d.recovery?.rebased(project.slug, card.id, step.conflicts);
    if (step.conflicts.length === 0) return rebased(null, step.moved);
    // What an earlier run already resolved is not resolved again (FIX-137).
    const restored = await prepare("restoring the saved conflict resolution", () => restoreKept(wt, branch));
    if (restored.length > 0)
      this.d.tell(project.slug, sessionId, `Gave back the earlier resolution of ${restored.join(", ")}.`);
    // Lockfiles are regenerated by their package manager, never resolved by hand (FIX-87).
    const lock = await prepare("regenerating conflicted lockfiles", (signal) =>
      regenerateLockfiles(
        wt,
        worktree,
        step.conflicts.filter((f) => !restored.includes(f)),
        this.d.lockfileExec,
        signal,
      ),
    );
    if (lock.regenerated.length > 0)
      this.d.tell(
        project.slug,
        sessionId,
        `Regenerated ${lock.regenerated.join(", ")} with the package manager.`,
      );
    const conflicts = lock.left;
    if (conflicts.length === 0) {
      const resolved = [...restored, ...lock.regenerated];
      const left = await prepare("finishing the rebase", () => finishRebase(wt, worktree, resolved));
      if (left.length === 0) return rebased(null);
      await abort();
      return {
        kind: "stopped",
        why: `Conflicts with ${defaultBranch} remain after resolving ${resolved.join(", ")}: ${left.join(", ")}`,
      };
    }
    const report = await this.converse(
      project,
      card,
      sessionId,
      worktree,
      [
        `boros squashed this card's branch into one commit and is rebasing it onto \`${defaultBranch}\`. The rebase stopped with conflicts in:`,
        ...conflicts.map((f) => `- ${f}`),
        ...(lock.regenerated.length > 0
          ? [
              "",
              `boros already regenerated ${lock.regenerated.join(", ")} with the package manager: leave it as it is.`,
            ]
          : []),
        ...(lock.failures.length > 0
          ? [
              "",
              "Regenerating these lockfiles failed; run the package manager yourself:",
              ...lock.failures.map((f) => `- ${f}`),
            ]
          : []),
        "",
        `Resolve every conflict following the conflict protocol ${withProtocol ? "below" : "in your instructions"}: keep both sides' intent, remove every conflict marker, and run the project's checks. Do not run git rebase, commit or push: boros finishes the rebase. Finish with the boros-report block (status done, or blocked with why).`,
        ...(withProtocol ? ["", this.d.conflictProtocol?.() ?? ""] : []),
      ]
        .join("\n")
        .trim(),
    );
    if (!report || this.cancelledWhy(project, card)) {
      await abort();
      return { kind: "cancelled" };
    }
    if (report.status !== "done") {
      await abort();
      return {
        kind: "stopped",
        why: `The conflicts with ${defaultBranch} were not resolved: ${report.summary}`,
      };
    }
    const left = await finishRebase(wt, worktree, conflicts);
    if (left.length > 0) {
      await abort();
      return {
        kind: "stopped",
        why: `Conflicts with ${defaultBranch} remain after the fang's resolution in: ${left.join(", ")}`,
      };
    }
    return rebased(report);
  }

  /**
   * Early integration (FIX-138, ADR 0062): bring the card's branch onto the current default branch before its pull
   * request and before each review round, so it is reviewed as it would merge. Conflicts go to the card's own fang,
   * in its session; a conflict it cannot resolve stops the card for `conflict` with its report as the reason. A card
   * that started from a queued dependency's branch is left for its merge, which brings it up to date once that
   * dependency merged. The caller pushes a branch that moved.
   */
  async integrate(
    this: CardRunner,
    project: Project,
    card: Card,
    sessionId: string,
    worktree: string,
    to: { base: string; defaultBranch: string; hasRemote: boolean },
  ): Promise<
    { kind: "integrated"; moved: boolean; report: FangReport | null } | { kind: "stopped"; outcome: Outcome }
  > {
    if (this.queueBaseOf(project.slug, card.id)) return { kind: "integrated", moved: false, report: null };
    const wt = new Git(worktree);
    // The default branch as it is now: another card may have merged since the last fetch.
    if (to.hasRemote)
      await this.prepareTurn(project, card, "fetching origin for early integration", () =>
        wt.tryRun("fetch", "--prune", "origin"),
      );
    // A retry for a conflict or a failed CI has the protocol in its fang's instructions already.
    const cause = this.retryOf(project.slug, card.id)?.cause;
    const withProtocol = cause !== "conflict" && cause !== "ci_failed";
    const step = await this.rebaseRetry(
      project,
      card,
      sessionId,
      worktree,
      to.base,
      to.defaultBranch,
      withProtocol,
    );
    if (step.kind === "cancelled")
      return { kind: "stopped", outcome: await this.cancelled(project, card, sessionId, worktree) };
    if (step.kind === "stopped")
      return {
        kind: "stopped",
        outcome: await this.stop(project, card, sessionId, worktree, step.why, "conflict"),
      };
    return { kind: "integrated", moved: step.moved, report: step.report };
  }
}
