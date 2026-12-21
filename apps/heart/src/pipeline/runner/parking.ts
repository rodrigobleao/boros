import type { Card, Project, RuntimeId } from "@boros/shared";
import type { QuotaWindow } from "../../feast/usage";
import { nextWakeup } from "../../feast/wakeups";
import { Git } from "../../git";
import type { CardRunner } from "../runner";
import { baseOf, QuotaParked, type QuotaPauseMatch } from "./support";

/** The cards (project/card) of each runner waiting in this process for a quota reset (see `quotaPausedCards`). */
const quotaWaits = new WeakMap<CardRunner, Set<string>>();

type Refusal = { runtime: RuntimeId | null; window: QuotaWindow };

/** The last quota refusal each session waited on (runtime and window), kept until a turn is accepted again. */
const lastRefusals = new WeakMap<CardRunner, Map<string, Refusal>>();

/**
 * The cards (project/card) waiting in this process for their runtime's quota to reset: no agent turn of theirs runs,
 * and their wake-up is stored (HEART-23), so a restart checkpoints them and they resume when it is due (boros#1704).
 */
export function quotaPausedCards(runner: CardRunner): ReadonlySet<string> {
  return quotaWaits.get(runner) ?? new Set();
}

/** Pausing cards for quota and parking them for other cards, and waking them again. */
export class RunnerParking {
  /**
   * Wake cards paused for quota now: their stored wake-ups become due and each resends its message in the same
   * session, on the same branch (never a cancel). A refusal just pauses it again. Returns the ids of the cards woken,
   * including parked ones the next tick starts.
   */
  wakeQuota(this: CardRunner, match: QuotaPauseMatch): string[] {
    const woken = new Set<string>();
    for (const w of this.d.wakeups?.makeDue(match, this.clock()) ?? []) woken.add(`${w.project}/${w.card}`);
    for (const [key, pause] of this.pauses) {
      const hit =
        "project" in match
          ? pause.project === match.project
          : pause.runtime === match.runtime && pause.window === match.window;
      if (!hit) continue;
      const card = key.slice(pause.project.length + 1);
      // A stored pause resumes only through its wake-up, so no other heart resumes it too.
      if (
        this.d.wakeups?.get(pause.project, card) &&
        !this.d.wakeups.consume(pause.project, card, this.clock())
      )
        continue;
      pause.wake();
      woken.add(key);
    }
    return [...woken].map((key) => key.slice(key.indexOf("/") + 1));
  }

  /**
   * Resume the cards waiting in this process whose stored wake-up is due, each consumed first (compare-and-set).
   * Returns the keys (project/card) woken.
   */
  wakeDueQuota(this: CardRunner): string[] {
    const woken: string[] = [];
    const wakeups = this.d.wakeups;
    if (!wakeups) return woken;
    for (const [key, pause] of this.pauses) {
      const card = key.slice(pause.project.length + 1);
      if (!wakeups.consume(pause.project, card, this.clock())) continue;
      pause.wake();
      woken.push(key);
    }
    return woken;
  }

  /** The clock quota pauses are compared with. */
  clock(this: CardRunner): Date {
    return this.d.now?.() ?? new Date();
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
    // The last refusal waited on, not the first pause's window: a fallback or a later refusal may have moved both.
    // A refusal of another runtime than the one that answered says nothing about the answering runtime's windows.
    const refusal = lastRefusals.get(this)?.get(sessionId) ?? null;
    lastRefusals.get(this)?.delete(sessionId);
    const runtime = this.d.sessions.get(sessionId)?.runtime;
    if (runtime) {
      const window = refusal && refusal.runtime === runtime ? refusal.window : null;
      this.d.quotaRestored?.(runtime, window, paused.since);
    }
  }

  /**
   * Pause the card until the runtime's quota resets, or until the next retry (`feast.quotaRetryMinutes`) in case the
   * provider reset it early, whichever comes first; a reset seen in a provider reading or the user's resume wakes it
   * sooner. The pause is stored with an absolute wake time (HEART-23): it survives a restart, the heart's tick resumes
   * it, and no timer here waits longer than one tick interval. A resumed turn refused at once backs off; resumes
   * refused again within a minute LOOP_CAP times in a row return "loop"; a reset more than a day away parks the card
   * (throws QuotaParked). Only the first pause of a refusal is notified.
   */
  waitForQuota(
    this: CardRunner,
    project: Project,
    card: Card,
    sessionId: string,
    worktree: string,
    quota: { window: "session" | "weekly"; resetsAt: string | null },
    refused: { first: boolean; turnMs: number; tokens: number },
  ): Promise<"resumed" | "cancelled" | "loop"> {
    // The pause is a phase of its own (HEART-165); whatever phase is open ends for it and starts again after.
    return this.inPhase(project, card, "quota", sessionId, () =>
      this.holdForQuota(project, card, sessionId, worktree, quota, refused),
    );
  }

  /** The wait of `waitForQuota`. */
  async holdForQuota(
    this: CardRunner,
    project: Project,
    card: Card,
    sessionId: string,
    worktree: string,
    quota: { window: "session" | "weekly"; resetsAt: string | null },
    refused: { first: boolean; turnMs: number; tokens: number },
  ): Promise<"resumed" | "cancelled" | "loop"> {
    const minutes = this.d.settings.get().feast.quotaRetryMinutes;
    const window: QuotaWindow = quota.window === "weekly" ? "weekly" : "session";
    const runtime = this.d.sessions.get(sessionId)?.runtime ?? null;
    const now = this.clock();
    const next = nextWakeup({
      now,
      previous: this.d.wakeups?.get(project.slug, card.id) ?? null,
      resetsAt: quota.resetsAt,
      retryMs: minutes * 60_000,
      marginMs: this.d.quotaMarginMs ?? 60_000,
      turnMs: refused.turnMs,
      tokens: refused.tokens,
    });
    if (next.kind === "loop") return "loop";
    const stored = this.d.wakeups?.schedule({
      project: project.slug,
      card: card.id,
      runtime,
      window,
      wakeAt: next.wakeAt.toISOString(),
      parked: next.parked,
      attempts: next.attempts,
      loops: next.loops,
    });
    const at = next.wakeAt.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
    if (next.parked) {
      await this.parkForQuota(project, card, sessionId, worktree, window, next.wakeAt);
      throw new QuotaParked(next.wakeAt.toISOString());
    }
    if (refused.first) {
      const every = `boros tries again every ${minutes} minutes in case it resets early`;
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
    // The refusal the card waits on now, whatever window or runtime an earlier pause of it was on (boros#1699). Kept
    // only while it waits: a loop, a park, a cancel or a failed wait leave no record behind.
    const refusals = lastRefusals.get(this) ?? new Map<string, Refusal>();
    lastRefusals.set(this, refusals);
    refusals.set(sessionId, { runtime, window });
    const key = `${project.slug}/${card.id}`;
    const wakeAt = next.wakeAt.getTime();
    const waiting = quotaWaits.get(this) ?? new Set<string>();
    quotaWaits.set(this, waiting);
    waiting.add(key);
    // A rescue session is the card's fang while it works (rescue-round.ts): a restart during its pause checkpoints it,
    // so the next run must resume it, not the fang it replaced (ADR 0071, ADR 0107). Put back once it goes on here.
    const rescue =
      this.active.get(key)?.fang === sessionId && this.d.sessions.get(sessionId)?.role === "rescue";
    const replaced = rescue ? this.resumable.interrupted("fang", project.slug, card.id, worktree) : null;
    if (rescue) this.resumable.remember("fang", project.slug, card.id, sessionId, worktree);
    try {
      await this.quotaPause(project, card, key, runtime, window, wakeAt, Boolean(stored));
      this.pauses.delete(key);
      // Woken while an update closed the turn gate: it still runs nothing, so it stays a card a restart checkpoints
      // until the gate opens. A reviewer's resend does not pass the gate by itself (boros#1704).
      await this.atTurnGate();
    } catch (error) {
      refusals.delete(sessionId);
      throw error;
    } finally {
      waiting.delete(key);
      if (rescue) {
        if (replaced) this.resumable.remember("fang", project.slug, card.id, replaced.session, worktree);
        else this.resumable.forget("fang", project.slug, card.id);
      }
    }
    if (this.cancelledWhy(project, card)) {
      refusals.delete(sessionId);
      return "cancelled";
    }
    return "resumed";
  }

  /** Wait in this process until the card's stored wake-up (or, without one, its wake time) is due, or it is woken. */
  async quotaPause(
    this: CardRunner,
    project: Project,
    card: Card,
    key: string,
    runtime: RuntimeId | null,
    window: QuotaWindow,
    wakeAt: number,
    stored: boolean,
  ): Promise<void> {
    await new Promise<void>((resolve) => {
      let timer: ReturnType<typeof setTimeout> | null = null;
      const done = () => {
        if (timer) clearTimeout(timer);
        resolve();
      };
      // Never longer than one tick: the clock is compared, not the timer trusted.
      const arm = () => {
        const left = Math.max(0, wakeAt - this.clock().getTime());
        timer = setTimeout(check, Math.min(left, this.d.tickMs?.() ?? 5_000));
        timer.unref?.();
      };
      const check = () => {
        const due = this.clock().getTime() >= wakeAt;
        if (due && (!stored || this.d.wakeups?.consume(project.slug, card.id, this.clock()))) done();
        else arm();
      };
      this.pauses.set(key, { project: project.slug, runtime, window, wake: done });
      arm();
    });
  }

  /**
   * Park a card whose quota resets more than a day from now: its work is kept in its worktree and on its branch, its
   * session ends, and it goes back to Ready, held there until its wake-up is due. The run then ends held, releasing
   * its lease and its slot.
   */
  async parkForQuota(
    this: CardRunner,
    project: Project,
    card: Card,
    sessionId: string,
    worktree: string,
    window: QuotaWindow,
    wakeAt: Date,
  ): Promise<void> {
    const when = wakeAt.toISOString();
    await this.keepWork(worktree, `wip(${card.id}): kept while waiting for the quota reset`).catch((e) =>
      this.d.tell(
        project.slug,
        sessionId,
        `Uncommitted work could not be kept: ${e instanceof Error ? e.message : String(e)}`,
      ),
    );
    const why = `The runtime's ${window} quota is used up until ${when}, more than a day away.`;
    this.d.tell(
      project.slug,
      sessionId,
      `Parked: ${why} Its work is kept on its branch, its lease and slot are free, and it continues by itself then.`,
    );
    await this.d.backend
      .comment(
        project,
        card,
        `### boros parked this card for quota\n\n${why} It waits in Ready and continues on its branch by itself at ${when}, or sooner when the window resets early or you run \`boros resume\`.`,
      )
      .catch(() => {});
    this.d.notify("card.handoff", `${card.id} parked until ${when}`, why, `/p/${project.slug}/board`);
    this.attempts.note(project.slug, card.id, "quota", why);
    this.d.sessions.end(sessionId);
    await this.d.setCardStatus(project, card, "ready");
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
    // A card cancelled before it parks is never woken: nothing would end its wait (FIX-222).
    if (this.cancelledWhy(project, card)) return null;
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
      // Cancelled while its work was kept: the cancel found nothing parked to wake.
      if (this.cancelledWhy(project, card)) return resolve([]);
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
