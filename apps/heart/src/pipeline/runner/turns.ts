import type { Card, Project } from "@boros/shared";
import type { Unavailable } from "../../sessions/availability";
import type { FailOver, TurnResult } from "../../sessions/manager";
import { parseFangReport } from "../../sessions/protocol";
import type { CardRunner } from "../runner";
import { switchedComment } from "./failover";
import { errorText, HELD_NOTE, HeldOffline, OFFLINE_REASON } from "./support";

/**
 * Keeping a card's turns alive: the stall watchdog (HEART-66), holds while boros is offline (FIX-77) and the switch
 * to the next AI after an availability failure (ADR 0031).
 */
export class RunnerTurns {
  /**
   * Once the heart's process is about to end (a checkpoint for a restart, ADR 0031), a card's run waits here forever
   * instead of starting another turn: the process exits and the next one resumes the card from its checkpoint. If the
   * restart is called off (unhalt), the run goes on; true when it waited.
   */
  async untilRestart(this: CardRunner): Promise<boolean> {
    if (!this.halted) return false;
    await new Promise<void>((resolve) => this.haltWaiters.push(resolve));
    return true;
  }

  /** Stop every card's run before its next turn: the process is about to end. */
  halt(this: CardRunner): void {
    this.halted = true;
  }

  /**
   * The restart did not happen after all (a self-update that failed after its checkpoint): the runs go on in this
   * process, and the checkpoints of the cards still running are dropped, since their sessions continue here.
   */
  unhalt(this: CardRunner): void {
    if (!this.halted) return;
    this.halted = false;
    for (const { project, card } of this.activeCards()) {
      this.checkpoints.clear(project, card.id);
      this.resumable.takeReason(project, card.id);
    }
    const waiters = this.haltWaiters;
    this.haltWaiters = [];
    for (const wake of waiters) wake();
  }

  /** The fang sessions of running cards that are in the middle of an agent turn (not waiting for anyone). */
  turningSessions(this: CardRunner): string[] {
    const out: string[] = [];
    for (const entry of this.active.values()) {
      const fang = entry.fang;
      if (fang && !this.questions.has(fang) && this.d.sessions.get(fang)?.state === "running") out.push(fang);
    }
    return out;
  }

  /** Whether any running card's agent is in the middle of a turn: a self-update waits for it (ADR 0031). */
  turning(this: CardRunner): boolean {
    return this.turningSessions().length > 0;
  }

  /** Halt every card's run and interrupt the turns still running, before a restart that cannot wait longer. */
  async abortTurns(this: CardRunner): Promise<void> {
    this.halt();
    await Promise.all(
      this.turningSessions().map((id) =>
        this.d.sessions
          .interrupt(id)
          .catch((e: unknown) =>
            this.d.notify(
              "heart.problem",
              "Could not interrupt a turn before a restart",
              `${id}: ${errorText(e)}`,
            ),
          ),
      ),
    );
  }

  /**
   * Send a fang a message and wait for its turn, watching for a stall (HEART-66): a turn whose agent shows no progress
   * for `cards.stallMinutes` is interrupted and the fang is nudged once to continue; if it shows none for as long
   * again, the turn is given up and "stalled" returned. Only a running turn is watched: quota pauses, questions to the
   * user, CI and merges happen between turns and never count; nor does a turn waiting on a used-up quota window.
   */
  async watchedTurn(
    this: CardRunner,
    project: Project,
    card: Card,
    sessionId: string,
    message: string,
  ): Promise<TurnResult | "stalled"> {
    const limitMs = this.d.settings.get().cards.stallMinutes * 60_000;
    const turn = this.d.sessions.send(sessionId, message, "heart");
    if (!(limitMs > 0)) return turn;
    const first = await this.untilStall(project, card, sessionId, turn, limitMs);
    if (first !== "stalled") return first;
    const minutes = this.d.settings.get().cards.stallMinutes;
    this.d.tell(
      project.slug,
      sessionId,
      `No progress for ${minutes} minutes: boros interrupts the turn and nudges the fang once.`,
    );
    await this.interruptStalled(project, sessionId);
    // The interrupted turn must end before the nudge is sent; a runtime that does not even answer an interrupt stalls.
    const interrupted = await this.untilStall(project, card, sessionId, turn, limitMs);
    if (interrupted === "stalled") return "stalled";
    if (this.cancelledWhy(project, card)) return interrupted;
    // It ended just as it was interrupted: what it said stands.
    if (!interrupted.isError && parseFangReport(interrupted.text)) return interrupted;
    const nudge = this.d.sessions.send(
      sessionId,
      `boros saw no progress from you for ${minutes} minutes and interrupted your turn. If a command hung (a watcher, a server, a prompt waiting for input), do not run it again that way. Continue the card from where you are, and finish with the boros-report block (blocked with why, if you cannot go on).`,
      "heart",
    );
    const after = await this.untilStall(project, card, sessionId, nudge, limitMs);
    if (after === "stalled") {
      await this.interruptStalled(project, sessionId);
      return "stalled";
    }
    return after;
  }

  /** Interrupt a stalled turn; a failed interrupt is told in the fang's chat (the stall handling goes on). */
  async interruptStalled(this: CardRunner, project: Project, sessionId: string): Promise<void> {
    await this.d.sessions
      .interrupt(sessionId)
      .catch((e) =>
        this.d.tell(
          project.slug,
          sessionId,
          `boros could not interrupt the stalled turn: ${e instanceof Error ? e.message : String(e)}`,
        ),
      );
  }

  /**
   * Wait for a turn, or until it shows no progress for `limitMs`, counted from the latest of its last progress and
   * the start of this wait. A card cancelled meanwhile ends the wait with an empty error turn: the caller sees the
   * cancellation.
   */
  async untilStall(
    this: CardRunner,
    project: Project,
    card: Card,
    sessionId: string,
    turn: Promise<TurnResult>,
    limitMs: number,
  ): Promise<TurnResult | "stalled"> {
    const every = Math.max(10, Math.min(limitMs / 4, 30_000));
    const since = Date.now();
    let timer: NodeJS.Timeout | undefined;
    try {
      for (;;) {
        const tick = new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), every);
        });
        const done = await Promise.race([turn, tick]);
        clearTimeout(timer);
        if (done) return done;
        if (this.cancelledWhy(project, card)) return { text: "", isError: true, costUsd: 0, tokens: 0 };
        const idle = this.d.sessions.idleMs(sessionId);
        if (idle !== null && Math.min(idle, Date.now() - since) >= limitMs) return "stalled";
      }
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Hold a run that failed because boros is offline (FIX-77): its card stays in progress, its worktree and its fang's
   * session are kept for its next run, which resumes them once the connection returns (also after a restart). False
   * when the error is anything else.
   */
  async holdOffline(this: CardRunner, project: Project, card: Card, e: unknown): Promise<boolean> {
    const c = this.d.connectivity;
    if (!c) return false;
    if (!(e instanceof HeldOffline) && (await c.failed(e)) !== "offline") return false;
    const key = `${project.slug}/${card.id}`;
    c.hold(project.slug, card.id);
    this.resumable.setReason(project.slug, card.id, OFFLINE_REASON);
    this.d.db.kvSet(`interrupted:${key}`, "1");
    const fang = this.active.get(key)?.fang ?? null;
    if (fang) {
      this.d.tell(project.slug, fang, HELD_NOTE);
      this.d.sessions.end(fang);
    }
    return true;
  }

  /**
   * Send the heart's message to a session; a turn that fails because boros is offline is held until the connection
   * returns and sent again (FIX-77), never taken as the agent's answer. A cancelled card returns the failed turn.
   */
  async sendHeld(
    this: CardRunner,
    project: Project,
    card: Card,
    sessionId: string,
    text: string,
  ): Promise<TurnResult> {
    for (;;) {
      const turn = await this.d.sessions.send(sessionId, text, "heart");
      if (!turn.isError || turn.quota || turn.resumeRefused || !this.d.connectivity) return turn;
      if ((await this.d.connectivity.failed(turn.text)) !== "offline") return turn;
      if (!(await this.waitOnline(project, card, sessionId))) return turn;
    }
  }

  /**
   * Hold the card in its turn until boros is online again (FIX-77), its session waiting as it is; a restart meanwhile
   * resumes it from the held list. Returns false if the card was cancelled meanwhile; throws HeldOffline when the
   * session ended and cannot wait here.
   */
  async waitOnline(this: CardRunner, project: Project, card: Card, sessionId: string): Promise<boolean> {
    const c = this.d.connectivity;
    if (!c) return true;
    if (this.d.sessions.get(sessionId)?.state === "ended") throw new HeldOffline();
    const key = `${project.slug}/${card.id}`;
    c.hold(project.slug, card.id);
    this.resumable.setReason(project.slug, card.id, OFFLINE_REASON);
    this.d.tell(project.slug, sessionId, HELD_NOTE);
    await new Promise<void>((resolve) => {
      this.pauses.set(key, { project: project.slug, runtime: null, window: "session", wake: resolve });
      void c.waitOnline().then(resolve);
    });
    this.pauses.delete(key);
    c.release(project.slug, card.id);
    this.resumable.takeReason(project.slug, card.id);
    if (this.cancelledWhy(project, card)) return false;
    if (this.d.sessions.get(sessionId)?.state === "ended") throw new HeldOffline();
    this.d.tell(
      project.slug,
      sessionId,
      "Resumed: the connection is back; boros sends its last message again.",
    );
    return true;
  }

  /**
   * Move a card's session to the next eligible AI after an availability failure (ADR 0031), and say so on the card's
   * issue and in the session's chat. Null when no other AI is awake: the caller handles the failure as before.
   */
  async failOver(
    this: CardRunner,
    project: Project,
    card: Card,
    sessionId: string,
    unavailable: Unavailable,
  ): Promise<FailOver | null> {
    const switched = this.d.sessions.failOver(sessionId, unavailable);
    if (!switched) return null;
    const kind = this.d.sessions.get(sessionId)?.kind === "chew" ? "chew" : "fang";
    const comment = switchedComment(kind, switched);
    this.d.tell(project.slug, sessionId, comment.replace(/^### /, ""));
    await this.d.backend
      .comment(project, card, comment)
      .catch((e: unknown) => this.d.notify("heart.problem", `Could not comment on ${card.id}`, errorText(e)));
    return switched;
  }
}
