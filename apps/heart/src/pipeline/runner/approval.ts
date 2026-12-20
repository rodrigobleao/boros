import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Card, Project } from "@boros/shared";
import { Git } from "../../git";
import { type CiFailure, ciBrief, ciComment, readCiFailure } from "../../github/ci-log";
import { worktreeFolder } from "../../provisioning/worktrees";
import {
  CONSTITUTION_FILE,
  cardStep,
  effectiveRisk,
  type IrreversibleKind,
  irreversibleKind,
  irreversibleReason,
} from "../../scheduler/risk";
import { parseScope } from "../../scheduler/scope";
import { type FangReport, parseFangReport } from "../../sessions/protocol";
import type { CheckedOutReferences } from "../ci-heal";
import { type BlockCause, findCardBranch, type RecoveryPlan, stopComment } from "../recovery";
import type { CardRunner } from "../runner";
import { forgetInfraRerun, infraBlockedText, infraRerunOf } from "./ci-gate";
import { CI_RUNS, ciLogKey, MAIN_RED_WAIT, type Outcome, SavedPullRequest, STOPPED } from "./support";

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
   * Register the waiter synchronously so a tap just after restart is never lost. Recheck the branch before
   * restoring a wait, since a previous release could have parked a reversible card solely because of risk.
   */
  async resumeApproval(this: CardRunner, project: Project, card: Card): Promise<Outcome> {
    const key = `${project.slug}/${card.id}`;
    const worktree = join(this.d.worktreesDir, project.slug, worktreeFolder(card.id));
    let git: Git | null = null;
    let merged = false;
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
      // Waiting before anything async: the user may tap as soon as the heart is back (FIX-161).
      const approved = this.awaitApproval(project.slug, card.id);
      const hasRemote = (await git.tryRun("remote", "get-url", "origin")).ok;
      if (hasRemote) await git.tryRun("fetch", "origin");
      const defaultBranch = await git.defaultBranch();
      const base = hasRemote ? `origin/${defaultBranch}` : defaultBranch;
      const parkedRef = await findCardBranch(git, branch);
      const step = parkedRef.ref
        ? await this.irreversibleStep(
            card,
            git,
            this.queueBaseOf(project.slug, card.id)?.sha ?? base,
            parkedRef.ref,
          )
        : null;
      if (!step || (await this.approvedBefore(project.slug, card.id, git, branch))) {
        // Nothing to ask again.
        this.approvals.delete(key);
      } else {
        // Stopped between the tap and recording it, or the branch changed since: the approval is asked again, unless
        // it was just given. Its place in the Approvals page was kept in the database.
        if (this.awaitingApproval(project.slug, card.id)) {
          if (card.status !== "awaiting_approval")
            await this.d.setCardStatus(project, card, "awaiting_approval");
          if (this.d.queue && !this.d.queue.isWaiting(project.slug, card.id))
            this.d.queue.awaitApproval({
              ...this.restoredEntry(project, card, parked.pr),
              note: irreversibleReason(step),
            });
        }
        await approved;
        if (!this.cancelledWhy(project, card) && !this.drops.has(key))
          await this.keepApproval(project.slug, card.id, git, branch);
      }
      // Outside both: a drop may arrive while the branch is read.
      const dropped = this.takeDrop(project.slug, card.id);
      if (dropped !== null) return await this.dropToReady(project, card, parked.fang, dropped);
      if (!this.cancelledWhy(project, card)) {
        this.d.queue?.approved(project.slug, card.id);
        await this.startMerging(project, this.current(project, card));
      }
      const current = this.current(project, card);
      // The worktree of the interrupted run may be left behind: keep what is in it before removing it.
      const before = `wip(${card.id}): kept before merging`;
      if (!(await this.releaseWorktree(project, current, git, worktree, before)))
        throw new Error(`The work in ${worktree} could not be kept, so it is not removed`);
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
        risk: effectiveRisk(current, project.slug, this.d.settings.get()),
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
      merged = outcome === "merged";
      return outcome;
    } catch (e) {
      // Nobody waits for an approval any more: a tap during what follows must not seem to be taken.
      this.approvals.delete(key);
      // Offline (FIX-77): held, its approval kept; it merges once the connection returns.
      if (await this.holdOffline(project, card, e)) return "held";
      // As in run(): a crash leaves nobody to move the card on, so it is blocked with the error as its reason. An
      // approval already given stays recorded: the same files merge without asking again.
      await this.blockCrashed(project, card, e);
      throw e;
    } finally {
      // Out of the merge queue (a merged card left it already). A restart never gets here: its place is kept.
      this.d.queue?.leave(project.slug, card.id, "its merge ended");
      this.active.delete(key);
      this.approvals.delete(key);
      this.merging.delete(key);
      this.d.db.run("DELETE FROM leases WHERE project = ? AND card_id = ?", project.slug, card.id);
      // Merged work is on the default branch; anything else is kept before the worktree goes.
      if (git)
        await (merged
          ? git.removeWorktree(worktree)
          : this.releaseWorktree(project, card, git, worktree, `wip(${card.id}): kept at the end of its run`)
        ).catch(() => {});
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

  /**
   * The irreversible step a card's merge would take (boros#156), read from the files its branch changed since `base`
   * and its own words, or null. Only such a card waits for the user's approval; every other one merges without
   * waiting, whatever its risk and `quality.approvalRisks`.
   */
  async irreversibleStep(
    this: CardRunner,
    card: Card,
    worktree: Git,
    base: string,
    ref = "HEAD",
  ): Promise<IrreversibleKind | null> {
    // A path-limited diff also catches moving the Constitution away, which --name-only may show as just its new name.
    const file = await worktree.run(
      "diff",
      "--name-only",
      "--no-renames",
      `${base}...${ref}`,
      "--",
      CONSTITUTION_FILE,
    );
    return irreversibleKind(cardStep(card, file ? [file] : []));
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

  /**
   * Swallow: merge, one at a time, only with green (or absent) checks, then digest the card. A red pull request is
   * healed first when the card's fang is live (HEART-29, mergeHealing).
   */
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
      /** Set when the card's fang is live and may fix a red pull request; absent, a red one stops the card. */
      fix?: { references: CheckedOutReferences };
    },
  ): Promise<Outcome> {
    const { project, card, risk, worktree, branch, defaultBranch, pr, report } = m;
    const cancelled = () => this.cancelled(project, card, m.fang, worktree);
    // A red main fails every card's CI: the card is never blamed for it (FIX-110). While main is red its fang is not
    // asked to fix the failure, and a failed CI waits for main to be green, outside the merge lock (the fix merges
    // meanwhile), then runs again on the fixed main.
    // A CI incident (FIX-97) pauses merges: the card waits with its pull request, holding no agent slot.
    const key = `${project.slug}/${card.id}`;
    const paused = () => this.d.ciHealth?.paused(project.slug, card.id) ?? false;
    const healing = async () => {
      await this.holdForCi(project, card, branch, m.fang, paused);
      return await this.inPhase(project, card, "merge", m.fang, () =>
        this.mergeHealing(this.d.mainHealth?.known(project, card) || paused() ? { ...m, fix: undefined } : m),
      );
    };
    let told = false;
    this.ciWaits.delete(key);
    let merged = await healing();
    for (;;) {
      if (merged.kind !== "unmerged") break;
      if (merged.why === "ci_failed" && (await this.d.mainHealth?.red(project, card))) {
        if (!told) {
          told = true;
          this.d.tell(project.slug, m.fang, MAIN_RED_WAIT);
          await this.d.backend
            .comment(project, card, `### Waiting for main\n\n${MAIN_RED_WAIT}`)
            .catch(() => {});
        }
        if (!(await this.waitForMain(project, card))) return await cancelled();
      } else if (merged.why === "ci_cancelled" && this.ciWaits.delete(key)) {
        // CI did not run, or failed the same way on several cards: never this card's fault. It waits for the
        // incident to close, then CI runs again.
        await this.holdForCi(
          project,
          card,
          branch,
          m.fang,
          () => this.d.ciHealth?.blocking(project.slug, card.id) ?? false,
        );
        if (this.cancelledWhy(project, card)) return await cancelled();
      } else break;
      merged = await healing();
    }
    if (merged.kind === "ended") return merged.outcome;
    if (merged.kind === "unmerged") {
      // CI stayed red on GitHub infrastructure through every rerun (boros#1450): never the code's failure.
      const infra = merged.why === "ci_cancelled" ? infraRerunOf(this.d.db, project.slug, card.id) : null;
      forgetInfraRerun(this.d.db, project.slug, card.id);
      if (infra?.exhausted)
        return await this.stop(project, card, m.fang, worktree, infraBlockedText(infra), "ci_infrastructure");
      // A conflict resolution that fails CI counts as an attempt of the conflict, which resolves it again.
      const failedResolution = merged.why === "ci_failed" && m.cause === "conflict";
      // Read outside the merge lock: other cards' merges do not wait for a log.
      let ci: CiFailure | null = null;
      // The merge queue found it the culprit of a red batch (FIX-57): the failing checks are its blocked cause.
      if (merged.queue) {
        const checks = merged.queue.length > 0 ? merged.queue.join(", ") : "a check";
        const why = `CI failed in the merge queue: ${checks} failed with this card on top of ${defaultBranch} and the cards ahead of it, which passed without it.`;
        this.d.db.kvSet(ciLogKey(project.slug, card.id), `### Failing CI log\n\n${why}`);
        return await this.stop(project, card, m.fang, worktree, why, "ci_failed");
      }
      if (merged.why === "ci_failed") {
        const read = this.d.failedJobs;
        ci = await readCiFailure(read && (() => read(project, card, branch)));
        this.d.db.kvSet(ciLogKey(project.slug, card.id), ciBrief(ci));
      }
      const why =
        merged.why === "conflict"
          ? `The branch conflicts with ${defaultBranch}; it needs a new run of this card.`
          : merged.why === "ci_cancelled"
            ? `CI was cancelled ${CI_RUNS} times on the pull request, likely before it ran (no runner available); the code itself did not fail.`
            : failedResolution
              ? `CI failed on the commit that resolved the conflicts with ${defaultBranch}. ${ci?.summary}`
              : `CI failed on the pull request. ${ci?.summary}`;
      const cause = failedResolution ? "conflict" : merged.why;
      return await this.stop(project, card, m.fang, worktree, why, cause, [], ci ? ciComment(ci) : "");
    }

    forgetInfraRerun(this.d.db, project.slug, card.id);
    // Digest: evidence for the prey, the card report on the issue, general lessons as a prey proposal.
    this.d.recordMerge(project, card, worktree, merged.firstPass);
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

  /**
   * Wait for the card's main to be green, looking at the card's cancellation every tick interval. False when the card
   * was cancelled meanwhile.
   */
  async waitForMain(this: CardRunner, project: Project, card: Card): Promise<boolean> {
    const health = this.d.mainHealth;
    if (!health) return true;
    let green = false;
    const done = health.green(project, card).then(() => {
      green = true;
    });
    while (!green) {
      if (this.cancelledWhy(project, card)) return false;
      await Promise.race([done, new Promise((r) => setTimeout(r, this.d.tickMs?.() ?? 5_000))]);
    }
    return !this.cancelledWhy(project, card);
  }
}
