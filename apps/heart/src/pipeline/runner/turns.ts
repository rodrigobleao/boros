import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Card, CardPhase, Project } from "@boros/shared";
import { Connectivity } from "../../connectivity/connectivity";
import { withGitSignal } from "../../git";
import { worktreeFolder } from "../../provisioning/worktrees";
import type { Unavailable } from "../../sessions/availability";
import type { FailOver, TurnResult } from "../../sessions/manager";
import { parseFangReport } from "../../sessions/protocol";
import type { PhaseWho } from "../../timeline/record";
import { RESTART_CALLED_OFF } from "../resume";
import type { CardRunner } from "../runner";
import { switchedComment, unreachableNotice } from "./failover";
import { errorText, HELD_NOTE, HeldOffline, OFFLINE_REASON } from "./support";

/** A run can stall before the session supervisor has a turn to watch. */
export class PreTurnStall extends Error {
  constructor(step: string) {
    super(
      `The card stalled before sending a fang turn while ${step} (limit ${PRE_TURN_LIMIT_MS / 60_000} minutes).`,
    );
  }
}

const PRE_TURN_LIMIT_MS = 3 * 60_000;

/** Keyed by the active run, so a retry starts its own watch even if it resumes the same fang session. */
export const preparingRuns = new WeakSet<{ fang: string | null }>();

/** The gate fang turns wait at while a self-update is about to restart (HEART-118). */
export interface TurnGate {
  /** Resolves when the gate opens. */
  opened: Promise<void>;
  open: () => void;
  /** When it opens by itself (ms, real time). */
  until: number;
}

/**
 * Keeping a card's turns alive: the turn gate of a self-update (HEART-118), holds while boros is offline (FIX-77) and
 * the switch to the next AI after an availability failure (ADR 0031). Session supervision takes over after a turn
 * is sent (HEART-122).
 */
export class RunnerTurns {
  /** Record a preparation step in the fang's chat and bound the wait independently of turn supervision. */
  async prepareTurn<T>(
    this: CardRunner,
    project: Project,
    card: Card,
    step: string,
    go: (signal?: AbortSignal) => Promise<T>,
  ): Promise<T> {
    const run = this.active.get(`${project.slug}/${card.id}`);
    if (!run || !preparingRuns.has(run)) return go();
    const { fang } = run;
    if (fang) this.d.tell(project.slug, fang, `Preparing the fang turn: ${step}.`);
    const controller = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    const elapsed = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        const error = new PreTurnStall(step);
        reject(error);
        controller.abort(error);
      }, PRE_TURN_LIMIT_MS);
    });
    try {
      return await Promise.race([withGitSignal(controller.signal, go), elapsed]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** An intentional wait can span several preparation deadlines. Keep its reason visible until it ends. */
  async waitBeforeTurn<T>(
    this: CardRunner,
    project: Project,
    sessionId: string,
    step: string,
    go: () => Promise<T>,
  ): Promise<T> {
    const progress = () => this.d.tell(project.slug, sessionId, `Preparing the fang turn: ${step}.`);
    progress();
    const timer = setInterval(progress, PRE_TURN_LIMIT_MS);
    timer.unref();
    try {
      return await go();
    } finally {
      clearInterval(timer);
    }
  }

  /** Who does a phase's work: the session, and the runtime and model it runs on (HEART-165). */
  phaseWho(this: CardRunner, sessionId: string | null): PhaseWho {
    if (!sessionId) return {};
    const route = this.d.sessions.route(sessionId);
    return {
      session: sessionId,
      runtime: route?.runtime ?? this.d.sessions.get(sessionId)?.runtime ?? null,
      model: route?.model ?? null,
    };
  }

  /**
   * Run `go` as one phase of the card's timeline (HEART-165). The phases open now end first and open again after, so
   * a merge that waits for CI or a fix does not count the wait twice.
   */
  async inPhase<T>(
    this: CardRunner,
    project: Project,
    card: Card,
    phase: CardPhase,
    sessionId: string | null,
    go: () => Promise<T>,
  ): Promise<T> {
    const back = this.phases.pause(project.slug, card.id);
    try {
      return await this.phases.track(project.slug, card.id, phase, this.phaseWho(sessionId), go);
    } finally {
      back();
    }
  }

  /**
   * A fang's turn, supervised (HEART-122: the session supervision nudges, kills and resumes, wraps up or escalates it;
   * an escalated turn carries `escalated`). A session started fresh after a failed resume (HEART-22) that completes a
   * turn is resumed for good: a later failure is an ordinary one, not a failed resume.
   */
  async watchedTurn(
    this: CardRunner,
    project: Project,
    card: Card,
    sessionId: string,
    message: string,
  ): Promise<TurnResult> {
    const turn = await this.stallWatchedTurn(project, card, sessionId, message);
    if (!turn.isError) this.freshened.delete(sessionId);
    return turn;
  }

  /**
   * Wait for the user's answer to a question the fang asked before a restart (HEART-22): the card stays in
   * needs_decision, and the answer resumes the same session. Null when the card was cancelled meanwhile.
   */
  async awaitAnswer(
    this: CardRunner,
    project: Project,
    card: Card,
    sessionId: string,
    question: string,
  ): Promise<string | null> {
    this.escalated.add(sessionId);
    this.d.sessions.setState(sessionId, "waiting_user");
    this.questions.set(sessionId, question);
    const reply = await new Promise<string>((resolve) => this.replyWaiters.set(sessionId, resolve));
    this.questions.delete(sessionId);
    if (/^cancel\b/i.test(reply.trim()) || this.cancelledWhy(project, card)) return null;
    // Bounded like any preparation step: the resumed fang has no turn to supervise yet.
    await this.prepareTurn(project, card, "resuming the card after the answer", () =>
      this.d.setCardStatus(project, card, "in_progress"),
    );
    return reply;
  }

  /**
   * A fang's turn. No turn starts while a self-update is about to restart (HEART-118): the fang waits at the turn gate,
   * and the restart checkpoints it between turns. A turn aborted for a restart that is then called off (a failed
   * update) is not the fang's answer: the fang is told and goes on in the same session. Stalls are the session
   * supervision's (HEART-122), which replaced HEART-66's timer.
   */
  async stallWatchedTurn(
    this: CardRunner,
    project: Project,
    card: Card,
    sessionId: string,
    message: string,
  ): Promise<TurnResult> {
    const gate = () =>
      this.turnGate
        ? this.waitBeforeTurn(project, sessionId, "waiting for the turn gate", () => this.atTurnGate())
        : this.atTurnGate();
    await gate();
    if (this.cancelledWhy(project, card)) return { text: "", isError: true, costUsd: 0, tokens: 0 };
    let turn = await this.untilCancelled(project, card, this.sendTracked(project, card, sessionId, message));
    while (!turn.escalated && this.abortedForRestart.delete(sessionId)) {
      // It ended just as it was interrupted: what it said stands.
      if (!turn.isError && parseFangReport(turn.text)) break;
      if (this.cancelledWhy(project, card)) break;
      await gate();
      if (this.cancelledWhy(project, card)) break;
      // The restart did not happen: its checkpoint is not one to resume from.
      this.checkpoints.clear(project.slug, card.id);
      this.resumable.takeReason(project.slug, card.id);
      turn = await this.untilCancelled(
        project,
        card,
        this.sendTracked(project, card, sessionId, RESTART_CALLED_OFF),
      );
    }
    return turn;
  }

  /**
   * Wait for a turn, or until its card is cancelled: a cancelled card's turn ends with an empty error result at once,
   * even when its agent ignores the interrupt the cancel sent (the caller sees the cancellation).
   */
  async untilCancelled(
    this: CardRunner,
    project: Project,
    card: Card,
    turn: Promise<TurnResult>,
  ): Promise<TurnResult> {
    const stallMs = this.d.settings.get().supervision.stallMinutes * 60_000;
    const every = stallMs > 0 ? Math.max(10, Math.min(stallMs / 4, 1_000)) : 1_000;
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
      }
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Keep a fang's work on its card's branch before the attempt cap's wrap-up (HEART-122): the session supervision
   * calls it with the session it wraps up; sessions of no running card have nothing to keep.
   */
  async checkpointAttempt(this: CardRunner, sessionId: string): Promise<void> {
    for (const [key, run] of this.active) {
      if (run.fang !== sessionId) continue;
      const slug = key.slice(0, key.indexOf("/"));
      const worktree = join(this.d.worktreesDir, slug, worktreeFolder(run.card.id));
      if (existsSync(worktree))
        await this.keepWork(worktree, `wip(${run.card.id}): checkpoint before the attempt cap's wrap-up`);
    }
  }

  /** Send the heart's message to a fang and count its turn as under way until it ends (see `inTurn`). */
  sendTracked(
    this: CardRunner,
    project: Project,
    card: Card,
    sessionId: string,
    text: string,
  ): Promise<TurnResult> {
    const run = this.active.get(`${project.slug}/${card.id}`);
    if (run) preparingRuns.delete(run);
    const turn = this.d.sessions.send(sessionId, text, "heart");
    const mark = { key: `${project.slug}/${card.id}`, turn };
    this.inTurn.set(sessionId, mark);
    const done = () => {
      if (this.inTurn.get(sessionId) === mark) this.inTurn.delete(sessionId);
    };
    turn.then(done, done);
    return turn;
  }

  /** The running cards (project/card) whose fang is in the middle of a turn. */
  turnsRunning(this: CardRunner): string[] {
    return [...new Set([...this.inTurn.values()].map((t) => t.key))];
  }

  /**
   * Close the turn gate before a self-update's restart (HEART-118): fangs end the turn they are in, and start no new
   * one until the gate opens. It opens by itself after `maxMs` (real time), so a restart that never comes (a tick that
   * stopped reaching the update) cannot hold the cards forever. `null` opens it.
   */
  parkTurns(this: CardRunner, maxMs: number | null): void {
    if (maxMs === null) {
      const gate = this.turnGate;
      this.turnGate = null;
      gate?.open();
      return;
    }
    if (this.turnGate) return;
    let open = () => {};
    const opened = new Promise<void>((resolve) => {
      open = resolve;
    });
    const gate: TurnGate = { opened, open, until: Date.now() + Math.max(0, maxMs) };
    this.turnGate = gate;
  }

  /** Wait while the turn gate is closed (see `parkTurns`). */
  async atTurnGate(this: CardRunner): Promise<void> {
    for (;;) {
      const gate = this.turnGate;
      if (!gate) return;
      const left = gate.until - Date.now();
      if (left <= 0) {
        if (this.turnGate === gate) this.turnGate = null;
        gate.open();
        return;
      }
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([
        gate.opened,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, left);
          timer.unref?.();
        }),
      ]);
      clearTimeout(timer);
    }
  }

  /**
   * Right before a self-update's restart: interrupt every fang turn still under way and wait up to `waitMs` for those
   * turns to end, so their work is checkpointed between turns. A turn that does not even end then is checkpointed as
   * it is, like one a crash cuts short.
   */
  async abortTurns(this: CardRunner, waitMs: number): Promise<void> {
    const running = [...this.inTurn.entries()];
    for (const [sessionId] of running) {
      this.abortedForRestart.add(sessionId);
      await this.d.sessions.interrupt(sessionId).catch((e: unknown) => {
        this.d.notify(
          "heart.problem",
          "boros could not interrupt a turn before restarting",
          `${sessionId}: ${errorText(e)}`,
        );
      });
    }
    if (running.length === 0) return;
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      Promise.allSettled(running.map(([, t]) => t.turn)),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, waitMs);
      }),
    ]);
    clearTimeout(timer);
  }

  /**
   * Hold a starting card while GitHub refuses board writes (FIX-171): its status only waits in the outbox, and it
   * starts once the writes succeed.
   */
  holdWhileGitHubFails(this: CardRunner): void {
    const c = this.d.connectivity;
    if (c instanceof Connectivity && c.githubDown()) throw new HeldOffline();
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
   * Tell the user of each runtime that began to rest because it does not open (once per rest). The queue is the
   * heart's, so it may hold another project's notice: each links to the page of the project whose session found it
   * (`project`'s, the caller's, only for a session of no project).
   */
  tellRests(this: CardRunner, project: Project): void {
    for (const rested of this.d.sessions.takeRestNotices()) {
      const notice = unreachableNotice(rested);
      this.d.notify("heart.problem", notice.title, notice.body, `/p/${rested.project ?? project.slug}`);
    }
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
    // A runtime that does not open is told once, however the work went on (also when no other AI was awake).
    this.tellRests(project);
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
