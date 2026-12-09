import type { Card, Project } from "@boros/shared";
import type { QuotaWindow } from "../../feast/usage";
import { Git } from "../../git";
import type { CardRunner } from "../runner";
import { baseOf, type QuotaPauseMatch } from "./support";

/** Pausing cards for quota and parking them for other cards, and waking them again. */
export class RunnerParking {
  /**
   * Wake cards paused for quota now: each resends its message in the same session, on the same branch (never a
   * cancel). A refusal just pauses it again. Returns the ids of the cards woken.
   */
  wakeQuota(this: CardRunner, match: QuotaPauseMatch): string[] {
    const woken: string[] = [];
    for (const [key, pause] of this.pauses) {
      const hit =
        "project" in match
          ? pause.project === match.project
          : pause.runtime === match.runtime && pause.window === match.window;
      if (!hit) continue;
      pause.wake();
      woken.push(key.slice(pause.project.length + 1));
    }
    return woken;
  }

  /** Cards parked until other cards end, with what they wait for: their agent slots are free. */
  parkedCards(this: CardRunner): Array<{ project: string; card: string; waitFor: string[] }> {
    return [...this.parked.values()].map(({ project, card, waitFor }) => ({ project, card, waitFor }));
  }

  /**
   * Wake the parked cards of a project whose awaited cards have all ended (done, cancelled, blocked or gone), given
   * its current cards. Each continues where it stopped, in the same session and worktree; one whose awaited fix
   * ended blocked is told so, rather than waiting forever. Returns the ids woken.
   */
  resumeParked(this: CardRunner, project: string, cards: Card[]): string[] {
    const status = (id: string) => cards.find((c) => c.id === id)?.status;
    const ended = (id: string) => {
      const s = status(id);
      return s === undefined || s === "done" || s === "cancelled" || s === "blocked";
    };
    const woken: string[] = [];
    for (const [key, p] of this.parked)
      if (p.project === project && p.waitFor.every(ended)) {
        this.wakeParked(
          key,
          p.waitFor.filter((id) => status(id) === "blocked"),
        );
        woken.push(p.card);
      }
    return woken;
  }

  wakeParked(this: CardRunner, key: string, blocked: string[] = []): void {
    const p = this.parked.get(key);
    if (!p) return;
    this.parked.delete(key);
    p.wake(blocked);
  }

  /** Running cards whose fang may yield its slot at its next turn boundary: in a conversation, not parked. */
  pausable(this: CardRunner): Card[] {
    return [...this.active.entries()]
      .filter(([key, e]) => e.conversing && e.fang && !e.cancelled && !e.pauseFor && !this.parked.has(key))
      .map(([, e]) => e.card);
  }

  /**
   * Ask a running card to keep its work and yield its slot at its next turn boundary, until `waitFor` have ended.
   * Returns false if it cannot be paused.
   */
  requestPause(this: CardRunner, project: string, cardId: string, waitFor: string[]): boolean {
    const key = `${project}/${cardId}`;
    const entry = this.active.get(key);
    if (!entry?.conversing || entry.pauseFor || this.parked.has(key)) return false;
    entry.pauseFor = waitFor;
    return true;
  }

  /** Whether a running card was asked to yield its slot and has not resumed since (parked, or about to park). */
  pauseRequested(this: CardRunner, project: string, cardId: string): boolean {
    const key = `${project}/${cardId}`;
    return this.parked.has(key) || (this.active.get(key)?.pauseFor ?? null) !== null;
  }

  /** A paused card's turn was accepted again: say so, and let everything waiting on that window resume. */
  quotaBack(
    this: CardRunner,
    project: Project,
    sessionId: string,
    paused: { window: QuotaWindow; since: Date },
  ): void {
    this.d.tell(project.slug, sessionId, `Resumed: the runtime accepts work again.`);
    const runtime = this.d.sessions.get(sessionId)?.runtime;
    if (runtime) this.d.quotaRestored?.(runtime, paused.window, paused.since);
  }

  /**
   * Pause the card until the runtime's quota resets, or until the next retry (`feast.quotaRetryMinutes`) in case the
   * provider reset it early, whichever comes first; a reset seen in a provider reading or the user's resume wakes it
   * sooner. Only the first pause of a refusal is notified. Returns false if it was cancelled meanwhile.
   */
  async waitForQuota(
    this: CardRunner,
    project: Project,
    card: Card,
    sessionId: string,
    quota: { window: "session" | "weekly"; resetsAt: string | null },
    first: boolean,
  ): Promise<boolean> {
    const retry = this.d.settings.get().feast.quotaRetryMinutes * 60_000;
    const resets = quota.resetsAt ? Date.parse(quota.resetsAt) : Number.NaN;
    const untilReset = Number.isFinite(resets)
      ? Math.max(0, resets - Date.now()) + (this.d.quotaMarginMs ?? 60_000)
      : retry;
    const wait = Math.min(untilReset, retry);
    const window: QuotaWindow = quota.window === "weekly" ? "weekly" : "session";
    if (first) {
      const time = (ms: number) =>
        new Date(Date.now() + ms).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
      const at = time(untilReset);
      const every = `boros tries again every ${this.d.settings.get().feast.quotaRetryMinutes} minutes in case it resets early`;
      this.d.notify(
        "card.handoff",
        `${card.id} paused until ${at}`,
        `The runtime's ${window} quota is used up. The card continues by itself when it resets; ${every}.`,
        `/p/${project.slug}/board`,
      );
      this.d.tell(
        project.slug,
        sessionId,
        `Paused: the runtime's ${window} quota is used up. The card continues by itself at ${at}; ${every}.`,
      );
    }
    const key = `${project.slug}/${card.id}`;
    const runtime = this.d.sessions.get(sessionId)?.runtime ?? null;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, wait);
      timer.unref?.();
      this.pauses.set(key, {
        project: project.slug,
        runtime,
        window,
        wake: () => {
          clearTimeout(timer);
          resolve();
        },
      });
    });
    this.pauses.delete(key);
    return !this.cancelledWhy(project, card);
  }

  /** Take the pause a critical fix asked of this card, if any. */
  takePause(this: CardRunner, project: Project, card: Card): string[] | null {
    const entry = this.active.get(`${project.slug}/${card.id}`);
    const waitFor = entry?.pauseFor ?? null;
    if (entry) entry.pauseFor = null;
    return waitFor;
  }

  /**
   * Keep the card's work on its branch, free its agent slot and wait until every card in `waitFor` has ended. A
   * restart meanwhile puts the card back in Ready, and its next run continues on that branch. Returns the awaited
   * cards that ended blocked, or null if the card was cancelled meanwhile.
   */
  async park(
    this: CardRunner,
    project: Project,
    card: Card,
    sessionId: string,
    worktree: string,
    waitFor: string[],
    why: string,
  ): Promise<string[] | null> {
    const key = `${project.slug}/${card.id}`;
    const list = waitFor.join(", ");
    await this.keepWork(worktree, `wip(${card.id}): kept while waiting for ${list}`).catch((e) =>
      this.d.tell(
        project.slug,
        sessionId,
        `Uncommitted work could not be kept: ${e instanceof Error ? e.message : String(e)}`,
      ),
    );
    const earlier = this.retryOf(project.slug, card.id);
    this.saveRetry(project.slug, card.id, {
      reason: `It was paused: ${why}.`,
      blocked: `paused until ${list} ended`,
      found: true,
      branch: this.branchOf(project.slug, card),
    });
    this.d.tell(
      project.slug,
      sessionId,
      `Paused until ${list} ended: ${why}. Its work is kept on its branch and its agent slot is free; it continues by itself.`,
    );
    await this.d.backend
      .comment(
        project,
        card,
        `### boros paused this card

It waits for ${list}: ${why}. Its work is kept on its branch and its agent slot is free meanwhile; it continues by itself when ${list} ended.`,
      )
      .catch(() => {});
    this.d.notify(
      "card.handoff",
      `${card.id} paused for ${list}`,
      why.slice(0, 200),
      `/p/${project.slug}/board`,
    );
    this.d.sessions.setState(sessionId, "basked");
    const blocked = await new Promise<string[]>((resolve) => {
      this.parked.set(key, { project: project.slug, card: card.id, waitFor, wake: resolve });
      this.d.slotFreed?.();
    });
    this.saveRetry(project.slug, card.id, earlier);
    if (this.cancelledWhy(project, card)) return null;
    this.d.tell(
      project.slug,
      sessionId,
      blocked.length > 0
        ? `Resumed: ${list} ended, but ${blocked.join(", ")} ended blocked.`
        : `Resumed: ${list} ended.`,
    );
    return blocked;
  }

  /**
   * Merge the default branch into the card's branch after the cards it waited for ended, so the fang has their
   * fixes. A merge rather than a rebase: a branch with a pull request is pushed without force. Returns what to tell it.
   */
  async catchUp(this: CardRunner, worktree: string, ended: string[]): Promise<string> {
    const wt = new Git(worktree);
    const base = await baseOf(worktree);
    const done = ended.length > 0 ? `${ended.join(", ")} ended. ` : "";
    const merged = await wt.tryRun("merge", "--no-edit", base);
    if (merged.ok) return `${done}Your branch now has the latest ${base} merged in.`;
    await wt.tryRun("merge", "--abort");
    return `${done}Your branch could not take the latest ${base} (it conflicts): the fix is not in your worktree yet.`;
  }
}
