import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Card, Project } from "@boros/shared";
import { Git } from "../../git";
import { type CiFailure, ciBrief, ciComment, readCiFailure } from "../../github/ci-log";
import { effectiveRisk } from "../../scheduler/risk";
import { parseScope } from "../../scheduler/scope";
import { type FangReport, parseFangReport } from "../../sessions/protocol";
import { type BlockCause, findCardBranch, type RecoveryPlan, stopComment } from "../recovery";
import type { CardRunner } from "../runner";
import { CI_RUNS, ciLogKey, type Outcome, SavedPullRequest, STOPPED } from "./support";

/** Review, CI, the user's approval and the merge. */
export class RunnerApproval {
  /**
   * What a card left awaiting approval by an earlier process needs to merge once approved: its pull request and its
   * fang's final report. Null when either is unknown, so the card cannot wait for approval again.
   */
  parkedApproval(
    this: CardRunner,
    project: string,
    cardId: string,
  ): { pr: SavedPullRequest; fang: string; report: FangReport } | null {
    const saved = this.d.db.kvGet(`pr:${project}/${cardId}`);
    const pr = saved ? SavedPullRequest.safeParse(JSON.parse(saved)) : null;
    if (!pr?.success) return null;
    const fangs = this.d.db.all<{ id: string }>(
      "SELECT id FROM sessions WHERE project = ? AND card_id = ? AND kind = 'fang' ORDER BY started_at DESC, rowid DESC",
      project,
      cardId,
    );
    for (const { id } of fangs) {
      const report = this.d.sessions
        .messages(id)
        .filter((m) => m.role === "assistant")
        .map((m) => parseFangReport(m.text))
        .filter((r) => r !== null)
        .at(-1);
      if (report) return report.status === "done" ? { pr: pr.data, fang: id, report } : null;
    }
    return null;
  }

  /** Whether a card found awaiting approval after a restart can wait for it again (see resumeApproval). */
  canResumeApproval(this: CardRunner, project: string, cardId: string): boolean {
    return this.parkedApproval(project, cardId) !== null;
  }

  /**
   * After a restart, a card that was awaiting approval waits for it again: its pull request stays as it is until the
   * user approves, then it merges like any approved card. Check canResumeApproval first.
   */
  async resumeApproval(this: CardRunner, project: Project, card: Card): Promise<Outcome> {
    const key = `${project.slug}/${card.id}`;
    const worktree = join(this.d.worktreesDir, project.slug, card.id);
    let git: Git | null = null;
    try {
      const parked = this.parkedApproval(project.slug, card.id);
      if (!parked) throw new Error(`${card.id} has no pull request or report to merge after its approval`);
      // Registered inside the try: whatever throws from here on, the finally removes them again.
      this.active.set(key, {
        card,
        fang: parked.fang,
        cancelled: null,
        research: null,
        extendedTo: null,
        conversing: false,
        pauseFor: null,
      });
      const repo = project.repos.find((r) => r.name === card.repo);
      if (!repo) throw new Error(`${card.id} awaits approval for unknown repo "${card.repo}"`);
      git = new Git(repo.path);
      this.d.db.run(
        "INSERT OR REPLACE INTO leases (project, card_id, scopes, started_at) VALUES (?, ?, ?, ?)",
        project.slug,
        card.id,
        JSON.stringify(card.writeScope.map((w) => parseScope(w, card.repo))),
        new Date().toISOString(),
      );
      const branch = parked.pr.branch;
      if (!(await this.approvedBefore(project.slug, card.id, git, branch))) {
        // Stopped between the tap and recording it, or the branch changed since: the approval is asked again.
        if (card.status !== "awaiting_approval")
          await this.d.setCardStatus(project, card, "awaiting_approval");
        await this.awaitApproval(project.slug, card.id);
        if (!this.cancelledWhy(project, card)) await this.keepApproval(project.slug, card.id, git, branch);
      }
      if (!this.cancelledWhy(project, card)) await this.startMerging(project, this.current(project, card));
      const current = this.current(project, card);
      const hasRemote = (await git.tryRun("remote", "get-url", "origin")).ok;
      if (hasRemote) await git.tryRun("fetch", "origin");
      const defaultBranch = await git.defaultBranch();
      const base = hasRemote ? `origin/${defaultBranch}` : defaultBranch;
      // The worktree of the interrupted run may be left behind: its work is on the branch already.
      await git.removeWorktree(worktree).catch(() => {});
      const { ref } = await findCardBranch(git, branch);
      if (!ref) {
        this.forgetApproval(project.slug, card.id);
        this.saveRetry(project.slug, card.id, null);
        const why = `Branch \`${branch}\` no longer exists: it cannot be merged.`;
        // Nothing is left to merge: a retry would only start the approved work over, which is the user's call.
        const plan: RecoveryPlan = { kind: "digest", why: "the approved branch is gone" };
        this.d.recovery?.record(project.slug, card.id, "crash", why, plan);
        await this.d.setCardStatus(project, current, "blocked");
        await this.d.backend.comment(
          project,
          current,
          stopComment("crash", why, this.d.recovery ? plan : null),
        );
        this.d.tell(project.slug, parked.fang, `${STOPPED}${why}`);
        this.d.notify("card.blocked", `${card.id} blocked`, why, `/p/${project.slug}`);
        return "blocked";
      }
      if (ref.startsWith("refs/remotes/")) await git.run("branch", "--no-track", "-f", branch, ref);
      mkdirSync(dirname(worktree), { recursive: true });
      await git.run("worktree", "add", worktree, branch);
      const outcome = await this.swallow({
        project,
        card: current,
        risk: effectiveRisk(current, project.slug),
        git,
        worktree,
        branch,
        base,
        defaultBranch,
        hasRemote,
        pr: parked.pr,
        fang: parked.fang,
        report: parked.report,
        // Interrupted by a restart: not evidence of a first pass.
        firstPass: false,
        windowStart: "unknown",
      });
      this.forgetApproval(project.slug, card.id);
      return outcome;
    } catch (e) {
      // Offline (FIX-77): held, its approval kept; it merges once the connection returns.
      if (await this.holdOffline(project, card, e)) return "held";
      // As in run(): a crash leaves nobody to move the card on, so it is blocked with the error as its reason. An
      // approval already given stays recorded: the same files merge without asking again.
      await this.blockCrashed(project, card, e);
      throw e;
    } finally {
      this.active.delete(key);
      this.merging.delete(key);
      this.d.db.run("DELETE FROM leases WHERE project = ? AND card_id = ?", project.slug, card.id);
      await git?.removeWorktree(worktree).catch(() => {});
    }
  }

  /**
   * The approved card is merging: the board shows it at once, without its Approve button, until the merge ends (done,
   * or blocked with the reason it failed).
   */
  async startMerging(this: CardRunner, project: Project, card: Card): Promise<void> {
    this.merging.add(`${project.slug}/${card.id}`);
    if (card.status !== "merging") await this.d.setCardStatus(project, card, "merging");
  }

  approvalKey(this: CardRunner, project: string, cardId: string): string {
    return `approved:${project}/${cardId}`;
  }

  /**
   * Record that the user approved the files of the card's branch as they stand, so a crash before its merge does not
   * lose the approval. The tree, not the commit: a retry adds commits that may change nothing.
   */
  async keepApproval(
    this: CardRunner,
    project: string,
    cardId: string,
    git: Git,
    branch: string,
  ): Promise<void> {
    const { ref } = await findCardBranch(git, branch);
    if (!ref) return;
    this.d.db.kvSet(this.approvalKey(project, cardId), await git.run("rev-parse", `${ref}^{tree}`));
  }

  /** Whether the user already approved exactly the files the card's branch holds now. */
  async approvedBefore(
    this: CardRunner,
    project: string,
    cardId: string,
    git: Git,
    branch: string,
  ): Promise<boolean> {
    const approved = this.d.db.kvGet(this.approvalKey(project, cardId));
    if (!approved) return false;
    const { ref } = await findCardBranch(git, branch);
    return ref !== null && (await git.run("rev-parse", `${ref}^{tree}`)) === approved;
  }

  forgetApproval(this: CardRunner, project: string, cardId: string): void {
    this.d.db.run("DELETE FROM kv WHERE key = ?", this.approvalKey(project, cardId));
  }

  /** Swallow: merge, one at a time, only with green (or absent) checks, then digest the card. */
  async swallow(
    this: CardRunner,
    m: {
      project: Project;
      card: Card;
      risk: Card["risk"];
      git: Git;
      worktree: string;
      branch: string;
      base: string;
      defaultBranch: string;
      hasRemote: boolean;
      pr: { number: number; url: string };
      fang: string;
      report: FangReport;
      firstPass: boolean;
      /** Where the quota window stood when the run started; unknown for a run resumed after a restart. */
      windowStart: number | null | "unknown";
      /** The cause this run recovers from, if it is an automatic retry (ADR 0040). */
      cause?: BlockCause;
    },
  ): Promise<Outcome> {
    const { project, card, risk, git, worktree, branch, base, defaultBranch, hasRemote, pr, report } = m;
    const wt = new Git(worktree);
    const cancelled = () => this.cancelled(project, card, m.fang, worktree);
    if (this.cancelledWhy(project, card)) return await cancelled();
    const merged = await this.d.mergeLock(async () => {
      if (this.cancelledWhy(project, card)) return "cancelled" as const;
      if (hasRemote) {
        // Another card may have merged meanwhile: bring the branch up to date.
        await git.tryRun("fetch", "origin");
        if (!(await wt.rebase(base))) return "conflict" as const;
        await wt.run("push", "--force-with-lease", "origin", branch);
      }
      const state = await this.waitForChecks(project, card, branch);
      if (state === "failure") return "ci_failed" as const;
      if (state === "cancelled") return "ci_cancelled" as const;
      // CI passed: an earlier failure's log no longer says anything about the work.
      this.d.db.kvSet(ciLogKey(project.slug, card.id), "");
      if (this.cancelledWhy(project, card)) return "cancelled" as const;
      await this.d.backend.merge(project, card, pr.number, `${card.type}(${card.id}): ${card.title}`);
      return "merged" as const;
    });
    if (merged === "cancelled") return await cancelled();
    if (merged !== "merged") {
      // A conflict resolution that fails CI counts as an attempt of the conflict, which resolves it again.
      const failedResolution = merged === "ci_failed" && m.cause === "conflict";
      // Read outside the merge lock: other cards' merges do not wait for a log.
      let ci: CiFailure | null = null;
      if (merged === "ci_failed") {
        const read = this.d.failedJobs;
        ci = await readCiFailure(read && (() => read(project, card, branch)));
        this.d.db.kvSet(ciLogKey(project.slug, card.id), ciBrief(ci));
      }
      const why =
        merged === "conflict"
          ? `The branch conflicts with ${defaultBranch}; it needs a new run of this card.`
          : merged === "ci_cancelled"
            ? `CI was cancelled ${CI_RUNS} times on the pull request, likely before it ran (no runner available); the code itself did not fail.`
            : failedResolution
              ? `CI failed on the commit that resolved the conflicts with ${defaultBranch}. ${ci?.summary}`
              : `CI failed on the pull request. ${ci?.summary}`;
      const cause = failedResolution ? "conflict" : merged;
      return await this.stop(project, card, m.fang, worktree, why, cause, [], ci ? ciComment(ci) : "");
    }

    // Digest: evidence for the prey, the card report on the issue, general lessons as a prey proposal.
    this.d.recordMerge(project, card, worktree, m.firstPass);
    this.saveRetry(project.slug, card.id, null);
    await this.d.backend.comment(
      project,
      card,
      `### boros card report\n\n- PR: ${pr.url}\n- Risk: ${risk}\n\n${report.summary}\n\n**Decisions**\n${report.decisions.map((x) => `- ${x}`).join("\n") || "- none"}`,
    );
    const general = report.lessons.filter((l) => l.scope === "general");
    if (general.length > 0) await this.d.proposeToPrey(project, card, general).catch(() => {});
    // A run resumed after a restart does not know where the quota window stood when it started.
    if (m.windowStart !== "unknown")
      this.d.db.run(
        "UPDATE runs SET window_pct_start = ?, window_pct_end = ? WHERE card_id = ? AND project = ? AND window_pct_start IS NULL",
        m.windowStart,
        this.d.windowPct(),
        card.id,
        project.slug,
      );
    await this.d.setCardStatus(project, card, "done");
    this.d.sessions.end(m.fang);
    this.d.notify("card.finished", `${card.id} merged`, card.title, `/p/${project.slug}`);
    this.d.merged?.(project, card);
    return "merged";
  }
}
