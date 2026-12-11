import type { Card, Project, WriteRequest } from "@boros/shared";
import type { CardRunner } from "../runner";
import type { WriteDecision } from "./support";

/** What the heart asks of running cards: their fang, cancelling, replies, approvals and pending requests. */
export class RunnerControl {
  /** The fang session of a running card, if it has one. */
  fangOf(this: CardRunner, project: string, cardId: string): string | null {
    return this.active.get(`${project}/${cardId}`)?.fang ?? null;
  }

  /** What a waiting fang asked the user, or null if it is not waiting for an answer. */
  question(this: CardRunner, sessionId: string): string | null {
    const scope = [...this.scopes.values()].find((p) => p.sessionId === sessionId);
    if (scope) return `Waiting for your tap to widen the write scope with ${scope.paths.join(", ")}`;
    const write = [...this.writes.values()].find((p) => p.sessionId === sessionId);
    if (write)
      return `Waiting for your approval to write ${write.request.files.map((f) => f.path).join(", ")} (${write.request.label})`;
    return this.questions.get(sessionId) ?? null;
  }

  /**
   * Stop a running card: whatever it waits for (an answer, a write approval, a merge approval) is released, the
   * running turn is interrupted, and the card ends as cancelled at its next step. Returns false if it is not running.
   */
  cancel(this: CardRunner, project: string, cardId: string, reason: string): boolean {
    const key = `${project}/${cardId}`;
    // Out of the merge queue at once, running or not: a cancelled card never holds the cards behind it.
    this.d.queue?.leave(project, cardId, `cancelled: ${reason}`);
    const entry = this.active.get(key);
    if (!entry) {
      // An attempt no run is continuing (held offline, or cut by a restart) ends here.
      if (this.attempts.unfinished(project, cardId)) {
        this.attempts.note(project, cardId, "cancelled", reason);
        this.attempts.close(project, cardId, "cancelled");
      }
      return false;
    }
    entry.cancelled = reason;
    entry.pauseFor = null;
    this.pauses.get(key)?.wake();
    this.wakeParked(key);
    if (entry.fang) {
      const write = [...this.writes.values()].find((p) => p.sessionId === entry.fang);
      if (write) this.decideWrite(write.request.id, { kind: "reply", text: "cancel" });
      const scope = [...this.scopes.values()].find((p) => p.sessionId === entry.fang);
      if (scope) this.decideScope(scope.id, { kind: "reply", text: "cancel" });
      this.replyWaiters.get(entry.fang)?.("cancel");
      this.replyWaiters.delete(entry.fang);
      void this.d.sessions.interrupt(entry.fang).catch(() => {});
    }
    this.approve(project, cardId);
    return true;
  }

  /**
   * Abort a running card for a kill switch (HEART-36): like cancel, its running turn is interrupted and whatever it
   * waits for is released, but it ends back in Ready, its work kept on its branch and its worktree left for its next
   * run. Returns false if it is not running.
   */
  abort(this: CardRunner, project: string, cardId: string, reason: string): boolean {
    const key = `${project}/${cardId}`;
    if (!this.active.has(key) || this.aborts.has(key)) return false;
    this.aborts.set(key, reason);
    return this.cancel(project, cardId, reason);
  }

  /** Why the kill switch aborted this running card, or null. */
  abortedWhy(this: CardRunner, project: string, cardId: string): string | null {
    return this.aborts.get(`${project}/${cardId}`) ?? null;
  }

  /** Apply an edited card (budget, criteria, dependencies, scope) to a running card. Returns false if not running. */
  amend(this: CardRunner, project: string, card: Card): boolean {
    const entry = this.active.get(`${project}/${card.id}`);
    if (!entry) return false;
    entry.card = { ...card, status: entry.card.status };
    return true;
  }

  current(this: CardRunner, project: Project, card: Card): Card {
    return this.active.get(`${project.slug}/${card.id}`)?.card ?? card;
  }

  cancelledWhy(this: CardRunner, project: Project, card: Card): string | null {
    return this.active.get(`${project.slug}/${card.id}`)?.cancelled ?? null;
  }

  /** The UI routes a user message for a waiting fang here. Returns false if nobody waits for it. */
  deliverReply(this: CardRunner, sessionId: string, text: string): boolean {
    const take = this.waiterFor(sessionId, text);
    if (!take) return false;
    // Recorded before anything resumes, so it precedes the heart's message that passes it on.
    this.d.sessions.recordReply(sessionId, text);
    take();
    return true;
  }

  /** What hands a user message to whatever this fang waits for, or null if it waits for nothing. */
  waiterFor(this: CardRunner, sessionId: string, text: string): (() => void) | null {
    // A message is never an approval: it answers a pending write request without writing anything.
    const write = [...this.writes.values()].find((p) => p.sessionId === sessionId);
    if (write) return () => this.decideWrite(write.request.id, { kind: "reply", text });
    // Nor does it widen a write scope: only the user's tap does.
    const scope = [...this.scopes.values()].find((p) => p.sessionId === sessionId);
    if (scope) return () => this.decideScope(scope.id, { kind: "reply", text });
    const waiter = this.replyWaiters.get(sessionId);
    if (!waiter) return null;
    return () => {
      this.replyWaiters.delete(sessionId);
      waiter(text);
    };
  }

  /** The user approved a high-risk merge (after biometric confirmation). */
  approve(this: CardRunner, project: string, cardId: string): boolean {
    const k = `${project}/${cardId}`;
    const fn = this.approvals.get(k);
    // A second approve (a double tap, another device, a retried request) finds the card merging: nothing to do.
    if (!fn) return this.merging.has(k);
    this.approvals.delete(k);
    this.merging.add(k);
    fn();
    return true;
  }

  /** Whether a running card was approved and is merging now (until its merge ends, either way). */
  isMerging(this: CardRunner, project: string, cardId: string): boolean {
    return this.merging.has(`${project}/${cardId}`);
  }

  pendingApprovals(this: CardRunner): string[] {
    return [...this.approvals.keys()];
  }

  /** Requests to widen a card's write scope, waiting for the user's tap. */
  pendingScopes(
    this: CardRunner,
  ): Array<{ id: string; project: string; card: string; paths: string[]; question: string }> {
    return [...this.scopes.values()].map(({ id, project, card, paths, question }) => ({
      id,
      project,
      card,
      paths,
      question,
    }));
  }

  /** The user approved (tap), refused, or answered in the chat a request to widen a write scope. */
  decideScope(this: CardRunner, id: string, decision: WriteDecision): boolean {
    const pending = this.scopes.get(id);
    if (!pending) return false;
    this.scopes.delete(id);
    pending.decide(decision);
    return true;
  }

  pendingWrites(this: CardRunner): WriteRequest[] {
    return [...this.writes.values()].map((p) => p.request);
  }

  /** The user approved (after biometric confirmation) or rejected a write request. */
  decideWrite(this: CardRunner, id: string, decision: WriteDecision): boolean {
    const pending = this.writes.get(id);
    if (!pending) return false;
    this.writes.delete(id);
    pending.decide(decision);
    return true;
  }

  /** The cards running now, by project slug and card id. */
  activeCards(this: CardRunner): Array<{ project: string; card: Card }> {
    return [...this.active.entries()].map(([key, entry]) => ({
      project: key.slice(0, key.indexOf("/")),
      card: entry.card,
    }));
  }
}
