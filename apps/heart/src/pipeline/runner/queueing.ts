import type { Card, DropTo, Project } from "@boros/shared";
import { z } from "zod";
import { Connectivity } from "../../connectivity/connectivity";
import { buildIntegration, INTEGRATION_BRANCH, LocalMergeQueue } from "../../connectivity/integration";
import type { Git } from "../../git";
import { diffSize } from "../../queue/combined";
import type { Joining } from "../../queue/queue";
import { type IrreversibleKind, irreversibleReason } from "../../scheduler/risk";
import type { CardRunner } from "../runner";
import { HeldOffline, type Outcome } from "./support";

/**
 * Where a card started when its dependency waited in the merge queue: that card, and its branch's commit then. A card
 * started from the integration branch (boros#695) also records `stack`: every queued card merged into it, in order.
 */
const QueueBase = z.object({ dep: z.string(), sha: z.string(), stack: z.array(z.string()).optional() });
export type QueueBase = z.infer<typeof QueueBase>;
const queueBaseKey = (project: string, card: string) => `queue-base:${project}/${card}`;

/** How waiting for the user's approval ended. */
export type ApprovalEnd = { kind: "approved" } | { kind: "cancelled" } | { kind: "dropped"; reason: string };

/** The merge queue as a card run sees it (FIX-57): approvals, drops, and the card's place in the queue. */
export class RunnerQueueing {
  /** What a card brings to the merge queue: its files and diff size against the default branch, its pull request. */
  async queueEntry(
    this: CardRunner,
    project: Project,
    card: Card,
    wt: Git,
    base: string,
    pr: { number: number; url: string } | null,
    solo = false,
  ): Promise<Joining> {
    const current = this.current(project, card);
    return {
      project: project.slug,
      card: card.id,
      title: current.title,
      repo: card.repo,
      risk: current.risk,
      critical: current.priorityCritical === true,
      fix: current.type === "fix",
      dependsOn: current.dependsOn,
      files: await wt.changedFiles(base).catch(() => []),
      diffSize: await diffSize(wt, base).catch(() => 0),
      ...(solo ? { solo } : {}),
      pr,
    };
  }

  /**
   * Where a new run of the card starts when one of its dependencies waits in the merge queue (FIX-57): that card's
   * branch. Null when none does (it starts from the default branch).
   */
  async queueStart(
    this: CardRunner,
    project: Project,
    card: Card,
    git: Git,
    hasRemote: boolean,
    base = "HEAD",
  ): Promise<(QueueBase & { ref: string }) | null> {
    // GitHub unreachable (boros#695): the cards waiting in the local merge queue are not on any remote branch; the card
    // starts from the integration branch, the default branch with them merged on top, built here and never pushed.
    const under = this.offline() ? this.localQueue().under(card) : [];
    if (under.length > 0) {
      const built = await buildIntegration(
        git,
        base,
        under.map((e) => e.branch),
      );
      const stack = under.filter((e) => built.included.includes(e.branch)).map((e) => e.card);
      const last = stack.at(-1);
      if (last) return { dep: last, sha: built.sha, ref: INTEGRATION_BRANCH, stack };
    }
    for (const dep of card.dependsOn) {
      if (!this.d.queue?.isQueued(project.slug, dep)) continue;
      const branch = this.d.db.kvGet(`branch:${project.slug}/${dep}`);
      if (!branch) continue;
      const ref = hasRemote ? `origin/${branch}` : branch;
      const sha = await git.tryRun("rev-parse", "--verify", `${ref}^{commit}`);
      if (sha.ok) return { dep, sha: sha.out.trim(), ref };
    }
    return null;
  }

  /** The cards finished while GitHub was unreachable, waiting to open their pull requests (boros#695). */
  localQueue(this: CardRunner): LocalMergeQueue {
    return new LocalMergeQueue({ get: (k) => this.d.db.kvGet(k), set: (k, v) => this.d.db.kvSet(k, v) });
  }

  /** Whether GitHub cannot be reached now. */
  offline(this: CardRunner): boolean {
    const c = this.d.connectivity;
    return c instanceof Connectivity && c.isOffline();
  }

  /**
   * A finished card while GitHub cannot be reached: it joins the local merge queue, nothing is pushed, and its run ends
   * held with its work kept; once GitHub answers it resumes and opens its pull request in the queue's order.
   */
  queueLocally(this: CardRunner, card: Card, branch: string): never {
    this.localQueue().enqueue(card, branch, new Date());
    throw new HeldOffline();
  }

  /** Wait for the card's turn to open its pull request: the cards queued before it open theirs first. */
  async awaitQueueTurn(this: CardRunner, project: Project, card: Card): Promise<void> {
    const q = this.localQueue();
    while (!q.turn(project.slug, card.id).open) {
      if (this.cancelledWhy(project, card) || this.offline()) return;
      await new Promise((r) => setTimeout(r, 500));
    }
  }

  recordQueueBase(this: CardRunner, project: string, card: string, from: QueueBase): void {
    this.d.db.kvSet(
      queueBaseKey(project, card),
      JSON.stringify({ dep: from.dep, sha: from.sha, ...(from.stack ? { stack: from.stack } : {}) }),
    );
  }

  queueBaseOf(this: CardRunner, project: string, card: string): QueueBase | null {
    const raw = this.d.db.kvGet(queueBaseKey(project, card));
    if (!raw) return null;
    try {
      const parsed = QueueBase.safeParse(JSON.parse(raw));
      return parsed.success ? parsed.data : null;
    } catch {
      // Unreadable: the card's work is read against the default branch, as for any card.
      return null;
    }
  }

  /**
   * Right before its merge, a card that started from a queued dependency's branch leaves that work behind if the
   * dependency was dropped instead of merged: its branch is rebased onto the default branch without those commits.
   * A merged dependency needs nothing: the usual rebase drops its commits, already in the default branch. A card
   * started from the integration branch (boros#695) checks every card of its stack: one of them dropped is enough to
   * rebase it onto the default branch (the merged ones' work is there already). False when the rebase conflicts.
   */
  async offDroppedBase(
    this: CardRunner,
    project: Project,
    card: Card,
    wt: Git,
    base: string,
  ): Promise<boolean> {
    const from = this.queueBaseOf(project.slug, card.id);
    if (!from) return true;
    const stack = from.stack ?? [from.dep];
    // Still queued ahead of it: not dropped, it merges first (the queue's order puts dependencies first).
    // A card of the local merge queue that has not opened its pull request yet is still on its way too.
    const local = this.localQueue();
    if (stack.some((id) => this.d.queue?.isQueued(project.slug, id) || local.isQueued(project.slug, id)))
      return true;
    const cards = await this.d.backend.listCards(project);
    const removed = this.d.queue?.view(project.slug).removed ?? [];
    // Merged just before it in the same batch: its status may not say done yet, its removal does.
    const merged = (id: string) =>
      cards.find((c) => c.id === id)?.status === "done" ||
      removed.some((r) => r.card === id && r.outcome === "merged");
    this.d.db.run("DELETE FROM kv WHERE key = ?", queueBaseKey(project.slug, card.id));
    const dropped = stack.find((id) => !merged(id));
    if (dropped === undefined) return true;
    const moved = await wt.tryRun("rebase", "--onto", base, from.sha);
    if (!moved.ok) {
      await wt.tryRun("rebase", "--abort");
      return false;
    }
    const fang = this.fangOf(project.slug, card.id);
    const why = `${dropped}, whose branch this card started from, left the merge queue without merging: this card's branch was rebased onto the default branch without its commits.`;
    if (fang) this.d.tell(project.slug, fang, why);
    await this.d.backend.comment(project, card, `### Rebased off ${dropped}\n\n${why}`).catch(() => {});
    return true;
  }

  /** A card waiting for approval after a restart, when the queue lost its record: its files are read at its turn. */
  restoredEntry(
    this: CardRunner,
    project: Project,
    card: Card,
    pr: { number: number; url: string },
  ): Joining {
    return {
      project: project.slug,
      card: card.id,
      title: card.title,
      repo: card.repo,
      risk: card.risk,
      critical: card.priorityCritical === true,
      fix: card.type === "fix",
      dependsOn: card.dependsOn,
      files: [],
      diffSize: 0,
      pr,
    };
  }

  /**
   * Wait for the user's approval of a merge that takes an irreversible step (boros#156): `step` names which, and the
   * request and the card's issue say it. The card holds no agent slot meanwhile (the scheduler does not count it),
   * shows in the Approvals page's "Waiting for you", and its request is notified together with the others that arrive
   * with it. Once approved it joins the merge queue in its place and merges with no further action.
   */
  async waitForApproval(
    this: CardRunner,
    project: Project,
    card: Card,
    m: {
      step: IrreversibleKind;
      git: Git;
      worktree: Git;
      base: string;
      branch: string;
      pr: { number: number; url: string };
    },
  ): Promise<ApprovalEnd> {
    if (!(await this.approvedBefore(project.slug, card.id, m.git, m.branch))) {
      const entry = await this.queueEntry(project, card, m.worktree, m.base, m.pr);
      // Waiting, and told, before the board shows it: from the status change on, the user may approve it.
      const why = approvalWaitReason(m.step);
      this.d.queue?.awaitApproval({ ...entry, note: why });
      const approved = this.awaitApproval(project.slug, card.id);
      const notice = { project: project.slug, card: card.id, title: `${card.title} (${why})`, pr: m.pr.url };
      if (this.d.approvalNotices) this.d.approvalNotices.add(notice);
      else
        this.d.notify(
          "card.high_risk_approval",
          `${card.id} needs your approval`,
          `Irreversible change ready to merge, ${why}: ${m.pr.url}`,
          `/p/${project.slug}/board`,
        );
      await this.d.backend
        .comment(
          project,
          card,
          `### Waiting for your approval\n\nThis card ${why}, so it merges only once you approve it: ${m.pr.url}`,
        )
        .catch((e: unknown) => console.error(`[boros] ${card.id}: the approval wait comment failed:`, e));
      await this.d.setCardStatus(project, this.current(project, card), "awaiting_approval");
      // Its agent slot is free from now on: the next card may start at once.
      this.d.slotFreed?.();
      await approved;
      const dropped = this.takeDrop(project.slug, card.id);
      if (dropped !== null) return { kind: "dropped", reason: dropped };
      if (this.cancelledWhy(project, card)) return { kind: "cancelled" };
      await this.keepApproval(project.slug, card.id, m.git, m.branch);
    }
    if (this.cancelledWhy(project, card)) return { kind: "cancelled" };
    this.d.queue?.approved(project.slug, card.id);
    await this.startMerging(project, this.current(project, card));
    return { kind: "approved" };
  }

  /**
   * The user dropped a card from an approval batch: to Ready, where its next run continues on its branch, or to
   * Cancelled. False when the card is not waiting for an approval.
   */
  drop(this: CardRunner, project: string, cardId: string, to: DropTo, reason: string): boolean {
    const k = `${project}/${cardId}`;
    const waiter = this.approvals.get(k);
    if (!waiter) return false;
    this.d.queue?.leave(project, cardId, reason, "dropped");
    if (to === "cancelled") return this.cancel(project, cardId, reason);
    this.drops.set(k, reason);
    this.approvals.delete(k);
    waiter();
    return true;
  }

  /** Why the user dropped this card, once: null when it was not dropped. */
  takeDrop(this: CardRunner, project: string, cardId: string): string | null {
    const k = `${project}/${cardId}`;
    const reason = this.drops.get(k);
    this.drops.delete(k);
    return reason ?? null;
  }

  /** Send a dropped card back to Ready with the reason; its work stays on its branch for its next run. */
  async dropToReady(
    this: CardRunner,
    project: Project,
    card: Card,
    fang: string,
    reason: string,
  ): Promise<Outcome> {
    this.forgetApproval(project.slug, card.id);
    await this.d.setCardStatus(project, this.current(project, card), "ready");
    const why = `Dropped from the approval batch: ${reason}`;
    await this.d.backend
      .comment(
        project,
        card,
        `### Back to Ready\n\n${why}\n\nIts work stays on branch \`${this.branchOf(project.slug, card)}\`; its next run continues there.`,
      )
      .catch(() => {});
    this.d.tell(project.slug, fang, why);
    this.d.sessions.end(fang);
    return "dropped";
  }
}

/** Why a card waits for the user's approval: the irreversible step it takes (boros#156). */
export function approvalWaitReason(step: IrreversibleKind): string {
  return `waits for you because ${irreversibleReason(step)}`;
}
