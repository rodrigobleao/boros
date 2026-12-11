import type {
  BacklogLane,
  Card,
  ChatMode,
  InterviewEntry,
  InterviewQueueView,
  InterviewState,
  Settings,
} from "@boros/shared";
import { z } from "zod";
import type { Db } from "../db/database";
import type { QuotaWindow } from "../feast/usage";
import { interviewOrder } from "./order";

export interface InterviewQueueDeps {
  db: Db;
  settings: () => Settings;
  /** The session window's use in percent; null when unknown (never blocks). */
  windowPct: () => number | null;
  /** Why the heart opens no new interview now (a self-update draining), or null. */
  held?: () => string | null;
  /** The project's cards, fresh. */
  cards: (project: string) => Promise<Card[]>;
  /** Whether the card already has an open chat: the queue leaves it out. */
  hasOpenChat: (project: string, cardId: string) => boolean;
  /** Open the card's chat with `lick <ID>: <title>` in `mode`; `created` false when a chat was open already. */
  open: (project: string, card: Card, mode: ChatMode) => Promise<{ sessionId: string; created: boolean }>;
  /** Archive a chat (the heart then calls `chatArchived`, which finds nothing left to do). */
  archive: (sessionId: string) => void;
  /** Switch an open interview's chat to a mode. */
  setMode: (sessionId: string, mode: ChatMode) => void;
  publish: (project: string) => void;
  /** A lick all started over these cards, in order (its run summary reports each one's outcome). */
  started?: (project: string, cards: Array<{ card: string; title: string }>) => void;
  /**
   * What an open interview's session waits for now (HEART-123): the user (a question only the user answers) or a
   * used-up quota (a pause). The heart passes it to the session supervision, where a wait is never a stall.
   */
  report?: (sessionId: string, wait: "user" | "quota") => void;
  /** An interview gave up after its retries. */
  failed?: (project: string, card: string, why: string) => void;
  /** The lick all ended (nothing queued or open is left). */
  finished?: (project: string) => void;
  warn: (message: string) => void;
  now: () => Date;
}

interface QueueRow {
  project: string;
  lane: BacklogLane;
  mode: ChatMode;
  state: InterviewQueueView["state"];
  started_at: string;
}

/** An interview whose turn the runtime refused for quota. */
const QuotaPause = z.object({
  runtime: z.string(),
  window: z.enum(["session", "weekly"]),
  /** When the heart sends the message again. */
  retryAt: z.string(),
  /** When it was first refused. */
  since: z.string(),
  /** What the refused turn was answering. */
  message: z.string(),
});
export type QuotaPause = z.infer<typeof QuotaPause>;

export type PausedInterview = QuotaPause & { project: string; card: string; sessionId: string };

/** Which pauses to end early: a project's (`boros resume`), or those on a window that has room again. */
export type PauseMatch = { project: string } | { runtime: string; window: QuotaWindow };

/** What an interview does after its head actions failed. */
export type ActionRetry =
  | { kind: "retry"; retry: number; max: number }
  | { kind: "give_up"; retries: number };

/** What an operator action on the queue did (HEART-77): its changes in words, or why it changed nothing. */
export type QueueChange = { ok: true; changes: string } | { ok: false; refused: string };

/** An entry's state as stored: `skipped` entries (skip_interview) wait out of the queue's turn for a requeue. */
type EntryState = InterviewState | "skipped";

interface EntryRow {
  project: string;
  card_id: string;
  title: string;
  position: number;
  state: EntryState;
  skips: number;
  session_id: string | null;
  quota_pause: string | null;
  action_retries: number;
  gave_up: string | null;
}

/**
 * `lick all` (ADR 0030): a persistent queue of backlog interviews per project. It snapshots a lane of the backlog in
 * order when it starts, keeps at most `interview.maxParallel` of them open as card chats, and opens the next one
 * whenever an interview ends (its card promoted or cancelled, or the user drops it) or waits for a question only the
 * user can answer. No interview opens while the session window is at or above `feast.stopAtUsage`.
 */
export class InterviewQueue {
  private pumps = new Map<string, Promise<void>>();
  private again = new Set<string>();

  constructor(private readonly d: InterviewQueueDeps) {}

  // ---------- reading ----------

  private queue(project: string): QueueRow | undefined {
    return this.d.db.get<QueueRow>("SELECT * FROM interview_queues WHERE project = ?", project);
  }

  private entries(project: string): EntryRow[] {
    return this.d.db.all<EntryRow>(
      "SELECT * FROM interview_entries WHERE project = ? ORDER BY position, rowid",
      project,
    );
  }

  private entry(project: string, cardId: string): EntryRow | undefined {
    return this.d.db.get<EntryRow>(
      "SELECT * FROM interview_entries WHERE project = ? AND card_id = ?",
      project,
      cardId,
    );
  }

  private bySession(sessionId: string): EntryRow | undefined {
    return this.d.db.get<EntryRow>("SELECT * FROM interview_entries WHERE session_id = ?", sessionId);
  }

  /** Projects whose queue is running or stopping. */
  projects(): string[] {
    return this.d.db.all<{ project: string }>("SELECT project FROM interview_queues").map((r) => r.project);
  }

  private maxParallel(mode: ChatMode): number {
    return this.d.settings().interview.maxParallel[mode];
  }

  /** Why no interview opens now, or null. An unknown reading never holds them. */
  private held(): string | null {
    const heart = this.d.held?.() ?? null;
    if (heart) return heart;
    const pct = this.d.windowPct();
    const stop = this.d.settings().feast.stopAtUsage * 100;
    return pct !== null && pct >= stop
      ? `the session window is at ${Math.round(pct)}% (stop at ${Math.round(stop)}%)`
      : null;
  }

  view(project: string): InterviewQueueView | null {
    const q = this.queue(project);
    if (!q) return null;
    const rank: Record<InterviewState, number> = { open: 0, waiting: 1, queued: 2 };
    const all = this.entries(project);
    const entries: InterviewEntry[] = all
      .flatMap((e) => (e.state === "skipped" ? [] : [{ ...e, state: e.state }]))
      .sort((a, b) => rank[a.state] - rank[b.state] || a.position - b.position)
      .map((e) => ({
        card: e.card_id,
        title: e.title,
        state: e.state,
        skips: e.skips,
        sessionId: e.session_id,
      }));
    return {
      project,
      lane: q.lane,
      mode: q.mode,
      state: q.state,
      maxParallel: this.maxParallel(q.mode),
      held: this.held(),
      entries,
      skipped: all.filter((e) => e.state === "skipped").map((e) => e.card_id),
      startedAt: q.started_at,
    };
  }

  /** Interviews waiting for a question only the user can answer, in every project: the header counts them. */
  waitingCount(): number {
    return (
      this.d.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM interview_entries WHERE state = 'waiting'")
        ?.n ?? 0
    );
  }

  // ---------- commands ----------

  /** `lick all [long-term]`: queue the lane's backlog cards in order and open the first ones. */
  async start(project: string, lane: BacklogLane, mode: ChatMode = "autonomous"): Promise<string> {
    const existing = this.queue(project);
    if (existing)
      return existing.state === "stopping"
        ? "The previous lick all is stopping: it ends when its open interviews end. Start again after."
        : existing.state === "paused"
          ? `lick all over the ${existing.lane} backlog is paused: resume its interviews instead. ${this.summary(project)}`
          : `lick all is already running over the ${existing.lane} backlog: ${this.summary(project)}`;
    const cards = interviewOrder(await this.d.cards(project), lane).filter(
      (c) => !this.d.hasOpenChat(project, c.id),
    );
    if (cards.length === 0)
      return `No ${lane} backlog card to interview (cards with an open chat are left out).`;
    const now = this.d.now().toISOString();
    this.d.db.tx(() => {
      this.d.db.run(
        "INSERT INTO interview_queues (project, lane, mode, state, started_at) VALUES (?, ?, ?, 'running', ?)",
        project,
        lane,
        mode,
        now,
      );
      for (const [i, c] of cards.entries())
        this.d.db.run(
          "INSERT INTO interview_entries (project, card_id, title, position, state, skips) VALUES (?, ?, ?, ?, 'queued', 0)",
          project,
          c.id,
          c.title,
          i,
        );
    });
    this.d.started?.(
      project,
      cards.map((c) => ({ card: c.id, title: c.title })),
    );
    this.d.publish(project);
    await this.pump(project);
    return `lick all over ${cards.length} ${lane} backlog card(s), ${this.maxParallel(mode)} at a time (${mode}): ${this.summary(project)}`;
  }

  /** `lick stop`: no new interview opens; the queue ends when the open ones end. */
  stop(project: string): string {
    const q = this.queue(project);
    if (!q) return "No lick all is running.";
    this.d.db.tx(() => {
      this.d.db.run("UPDATE interview_queues SET state = 'stopping' WHERE project = ?", project);
      this.d.db.run(
        "DELETE FROM interview_entries WHERE project = ? AND state IN ('queued', 'skipped')",
        project,
      );
    });
    const open = this.entries(project).length;
    this.finishIfDone(project);
    this.d.publish(project);
    return open > 0
      ? `lick all stops: no new interview opens; it ends when the ${open} open interview(s) end.`
      : "lick all stopped.";
  }

  /** Switch the whole queue's mode: its open interviews and the next ones. */
  setMode(project: string, mode: ChatMode): void {
    if (!this.queue(project)) throw new Error("no lick all is running");
    this.d.db.run("UPDATE interview_queues SET mode = ? WHERE project = ?", mode, project);
    for (const e of this.entries(project)) if (e.session_id) this.d.setMode(e.session_id, mode);
    this.d.publish(project);
    this.schedule(project);
  }

  /**
   * The user skips a card: it moves to the end of the queue once (an open interview's chat is archived); skipped
   * again, it leaves the queue.
   */
  skip(project: string, cardId: string): void {
    const e = this.entry(project, cardId);
    if (!e) throw new Error(`${cardId} is not in the lick all queue`);
    if (e.skips >= 1)
      this.d.db.run("DELETE FROM interview_entries WHERE project = ? AND card_id = ?", project, cardId);
    else {
      const last =
        this.d.db.get<{ p: number }>(
          "SELECT MAX(position) AS p FROM interview_entries WHERE project = ?",
          project,
        )?.p ?? 0;
      this.d.db.run(
        "UPDATE interview_entries SET position = ?, skips = skips + 1, state = 'queued', session_id = NULL, quota_pause = NULL, action_retries = 0, gave_up = NULL WHERE project = ? AND card_id = ?",
        last + 1,
        project,
        cardId,
      );
    }
    if (e.session_id) this.d.archive(e.session_id);
    this.changed(project);
  }

  // ---------- operator actions (HEART-77) ----------

  /** pause_interviews: no new interview opens; open and waiting interviews continue. */
  pauseQueue(project: string): QueueChange {
    const q = this.queue(project);
    if (!q) return { ok: false, refused: `no lick all is running in ${project}` };
    if (q.state !== "running") return { ok: false, refused: `lick all in ${project} is already ${q.state}` };
    this.d.db.run("UPDATE interview_queues SET state = 'paused' WHERE project = ?", project);
    this.d.publish(project);
    return {
      ok: true,
      changes: `lick all in ${project} is paused: no new interview opens; the open ones continue. ${this.summary(project)}`,
    };
  }

  /** resume_interviews: a paused queue opens interviews again in its free slots. */
  resumeQueue(project: string): QueueChange {
    const q = this.queue(project);
    if (!q) return { ok: false, refused: `no lick all is running in ${project}` };
    if (q.state !== "paused")
      return { ok: false, refused: `lick all in ${project} is ${q.state}, not paused` };
    this.d.db.run("UPDATE interview_queues SET state = 'running' WHERE project = ?", project);
    this.changed(project);
    return { ok: true, changes: `lick all in ${project} opens interviews again. ${this.summary(project)}` };
  }

  /** skip_interview: the entry leaves the queue's turn, marked skipped; an open interview frees its slot. */
  skipEntry(project: string, cardId: string): QueueChange {
    const e = this.entry(project, cardId);
    if (!e) return { ok: false, refused: `${cardId} is not in ${project}'s lick all queue` };
    if (e.state === "skipped") return { ok: false, refused: `${cardId} is already skipped` };
    // The session is unlinked first: archiving the chat must not end the entry.
    this.d.db.run(
      "UPDATE interview_entries SET state = 'skipped', session_id = NULL, quota_pause = NULL, action_retries = 0, gave_up = NULL WHERE project = ? AND card_id = ?",
      project,
      cardId,
    );
    if (e.session_id) this.d.archive(e.session_id);
    this.changed(project);
    const chat = e.session_id ? " its chat is archived and its slot is free;" : "";
    return { ok: true, changes: `${cardId} is skipped:${chat} requeue it to interview it again.` };
  }

  /** requeue_interview: a skipped or failed (gave up) entry goes back to the end of the queue. */
  requeueEntry(project: string, cardId: string): QueueChange {
    const e = this.entry(project, cardId);
    if (!e) return { ok: false, refused: `${cardId} is not in ${project}'s lick all queue` };
    if (e.state !== "skipped" && !e.gave_up)
      return { ok: false, refused: `${cardId} is ${e.state}, not skipped or failed` };
    const last =
      this.d.db.get<{ p: number }>(
        "SELECT MAX(position) AS p FROM interview_entries WHERE project = ?",
        project,
      )?.p ?? 0;
    this.d.db.run(
      "UPDATE interview_entries SET state = 'queued', position = ?, session_id = NULL, quota_pause = NULL, action_retries = 0, gave_up = NULL WHERE project = ? AND card_id = ?",
      last + 1,
      project,
      cardId,
    );
    // A failed interview's chat is still open: the next interview of the card opens a new one.
    if (e.session_id) this.d.archive(e.session_id);
    this.changed(project);
    return {
      ok: true,
      changes: `${cardId} is back in ${project}'s lick all queue. ${this.summary(project)}`,
    };
  }

  /** The user drops a card: an open interview's chat is archived and the card leaves the queue. */
  drop(project: string, cardId: string): void {
    const e = this.entry(project, cardId);
    if (!e) throw new Error(`${cardId} is not in the lick all queue`);
    this.d.db.run("DELETE FROM interview_entries WHERE project = ? AND card_id = ?", project, cardId);
    if (e.session_id) this.d.archive(e.session_id);
    this.changed(project);
  }

  // ---------- quota pauses (principle 5) ----------

  /** The interview of this chat waits for the quota; false when the chat is not an interview of lick all. */
  pause(sessionId: string, pause: QuotaPause): boolean {
    if (!this.bySession(sessionId)) return false;
    this.d.db.run(
      "UPDATE interview_entries SET quota_pause = ? WHERE session_id = ?",
      JSON.stringify(pause),
      sessionId,
    );
    this.d.report?.(sessionId, "quota");
    return true;
  }

  /** End the chat's pause, if it has one, and return it. */
  unpause(sessionId: string): QuotaPause | null {
    const pause = this.parsePause(this.bySession(sessionId));
    this.d.db.run("UPDATE interview_entries SET quota_pause = NULL WHERE session_id = ?", sessionId);
    return pause;
  }

  pausedByQuota(): PausedInterview[] {
    return this.d.db
      .all<EntryRow>(
        "SELECT * FROM interview_entries WHERE quota_pause IS NOT NULL ORDER BY project, position, rowid",
      )
      .flatMap((e) => {
        const pause = this.parsePause(e);
        return pause && e.session_id
          ? [{ ...pause, project: e.project, card: e.card_id, sessionId: e.session_id }]
          : [];
      });
  }

  /** Make the matching pauses due now; returns their cards. */
  wake(match: PauseMatch): string[] {
    const retryAt = this.d.now().toISOString();
    return this.pausedByQuota()
      .filter((p) =>
        "project" in match
          ? p.project === match.project
          : p.runtime === match.runtime && p.window === match.window,
      )
      .map(({ project: _project, card, sessionId, ...pause }) => {
        this.pause(sessionId, { ...pause, retryAt });
        return card;
      });
  }

  private parsePause(e: EntryRow | undefined): QuotaPause | null {
    if (!e?.quota_pause) return null;
    try {
      return QuotaPause.parse(JSON.parse(e.quota_pause));
    } catch (error) {
      this.d.warn(`lick all: unreadable quota pause of ${e.card_id}: ${String(error)}`);
      return null;
    }
  }

  // ---------- failed head actions ----------

  /**
   * An open interview's head actions failed: count one more retry. `retry` when it may try again (at most
   * `interview.actionRetries` in a row), `give_up` when its retries are spent, null when the chat is not an open
   * interview of lick all (one waiting for the user hears the error with the user's next message).
   */
  actionFailed(sessionId: string): ActionRetry | null {
    const e = this.bySession(sessionId);
    if (e?.state !== "open") return null;
    const max = this.d.settings().interview.actionRetries;
    const retry = e.action_retries + 1;
    if (retry > max) return { kind: "give_up", retries: e.action_retries };
    this.d.db.run("UPDATE interview_entries SET action_retries = ? WHERE session_id = ?", retry, sessionId);
    return { kind: "retry", retry, max };
  }

  /** An interview's head actions all ran: its next failure starts the retries again. */
  actionsSucceeded(sessionId: string): void {
    this.d.db.run(
      "UPDATE interview_entries SET action_retries = 0 WHERE session_id = ? AND action_retries > 0",
      sessionId,
    );
  }

  /** An interview gave up after its retries: it leaves its slot (its chat stays open) and the digest says why. */
  giveUp(sessionId: string, why: string): void {
    const e = this.bySession(sessionId);
    if (!e) return;
    this.d.db.run(
      "UPDATE interview_entries SET state = 'waiting', gave_up = ? WHERE project = ? AND card_id = ?",
      why,
      e.project,
      e.card_id,
    );
    this.d.failed?.(e.project, e.card_id, why);
    this.changed(e.project);
  }

  /** A project's interviews that gave up after their retries, and why. */
  gaveUp(project: string): Array<{ card: string; why: string }> {
    return this.entries(project).flatMap((e) => (e.gave_up ? [{ card: e.card_id, why: e.gave_up }] : []));
  }

  // ---------- events from the heart ----------

  /**
   * A card's status was seen. A queued card that left the backlog leaves the queue; an interview whose card was
   * promoted or cancelled ends and its chat is archived. Cheap: called for every cached card.
   */
  cardChanged(project: string, card: Pick<Card, "id" | "status">): void {
    if (card.status !== "backlog") this.concluded(project, card.id);
  }

  /** The card's interview concluded: it leaves the queue (its slot is free) and its chat is archived. */
  concluded(project: string, cardId: string): void {
    const e = this.entry(project, cardId);
    if (!e) return;
    this.d.db.run("DELETE FROM interview_entries WHERE project = ? AND card_id = ?", project, cardId);
    if (e.session_id) this.d.archive(e.session_id);
    this.changed(project);
  }

  /** A chat was archived (the user dropped it, or its card ended): its interview ends. */
  chatArchived(sessionId: string): void {
    const e = this.bySession(sessionId);
    if (!e) return;
    this.d.db.run("DELETE FROM interview_entries WHERE project = ? AND card_id = ?", e.project, e.card_id);
    this.changed(e.project);
  }

  /** An interview waits for a question only the user can answer: its chat stays open and its slot is freed. */
  waiting(sessionId: string): void {
    const e = this.bySession(sessionId);
    if (!e) return;
    this.d.report?.(sessionId, "user");
    if (e.state === "waiting") return;
    this.d.db.run(
      "UPDATE interview_entries SET state = 'waiting' WHERE project = ? AND card_id = ?",
      e.project,
      e.card_id,
    );
    this.changed(e.project);
  }

  /**
   * After a restart: open interviews whose chat is gone end; the others are returned for the heart to resume, except
   * those paused for quota, which continue when their pause is due.
   */
  recover(isOpenChat: (sessionId: string) => boolean): Array<{ project: string; sessionId: string }> {
    const resumed: Array<{ project: string; sessionId: string }> = [];
    for (const project of this.projects()) {
      for (const e of this.entries(project)) {
        if (e.state === "queued" || e.state === "skipped") continue;
        if (e.session_id && isOpenChat(e.session_id)) {
          if (e.state === "open" && !e.quota_pause) resumed.push({ project, sessionId: e.session_id });
        } else
          this.d.db.run(
            "DELETE FROM interview_entries WHERE project = ? AND card_id = ?",
            project,
            e.card_id,
          );
      }
      this.finishIfDone(project);
    }
    return resumed;
  }

  // ---------- filling slots ----------

  /** Fill every project's free slots (the heart's tick: the window may have dropped below the stop). */
  async pumpAll(): Promise<void> {
    await Promise.all(this.projects().map((p) => this.pump(p)));
  }

  /** Open interviews while there are free slots; concurrent calls are merged into one more round. */
  pump(project: string): Promise<void> {
    const running = this.pumps.get(project);
    if (running) {
      this.again.add(project);
      return running;
    }
    const run = (async () => {
      do {
        this.again.delete(project);
        await this.fill(project);
      } while (this.again.has(project));
    })()
      .catch((e: unknown) =>
        this.d.warn(`lick all in ${project}: ${e instanceof Error ? e.message : String(e)}`),
      )
      .finally(() => this.pumps.delete(project));
    this.pumps.set(project, run);
    return run;
  }

  /** Wait for every pump in flight (tests). */
  async idle(): Promise<void> {
    while (this.pumps.size > 0) await Promise.allSettled([...this.pumps.values()]);
  }

  private async fill(project: string): Promise<void> {
    const q = this.queue(project);
    if (!q) return;
    if (q.state !== "running" || this.held()) {
      this.finishIfDone(project);
      return;
    }
    const slots = () =>
      this.maxParallel(this.queue(project)?.mode ?? q.mode) -
      this.entries(project).filter((e) => e.state === "open").length;
    if (slots() <= 0 || !this.entries(project).some((e) => e.state === "queued")) {
      this.finishIfDone(project);
      return;
    }
    const cards = new Map((await this.d.cards(project)).map((c) => [c.id, c]));
    while (slots() > 0) {
      const current = this.queue(project);
      if (current?.state !== "running" || this.held()) break;
      const next = this.entries(project).find((e) => e.state === "queued");
      if (!next) break;
      const card = cards.get(next.card_id);
      if (card?.status !== "backlog" || this.d.hasOpenChat(project, next.card_id)) {
        this.d.db.run(
          "DELETE FROM interview_entries WHERE project = ? AND card_id = ?",
          project,
          next.card_id,
        );
        continue;
      }
      // Holds its slot while the chat opens, so a concurrent round cannot open it twice.
      this.d.db.run(
        "UPDATE interview_entries SET state = 'open' WHERE project = ? AND card_id = ?",
        project,
        next.card_id,
      );
      try {
        const opened = await this.d.open(project, card, current.mode);
        if (!opened.created)
          this.d.db.run(
            "DELETE FROM interview_entries WHERE project = ? AND card_id = ?",
            project,
            next.card_id,
          );
        else
          this.d.db.run(
            "UPDATE interview_entries SET session_id = ? WHERE project = ? AND card_id = ? AND state = 'open'",
            opened.sessionId,
            project,
            next.card_id,
          );
      } catch (e) {
        // Back in its place; the next tick tries again (principle: recover by itself).
        this.d.db.run(
          "UPDATE interview_entries SET state = 'queued' WHERE project = ? AND card_id = ?",
          project,
          next.card_id,
        );
        this.d.warn(
          `lick all could not open ${next.card_id}'s chat: ${e instanceof Error ? e.message : String(e)}`,
        );
        break;
      }
      this.d.publish(project);
    }
    this.finishIfDone(project);
  }

  /**
   * The queue ends when nothing is queued, open or waiting (a stopping one when its open interviews ended); skipped
   * entries end with it.
   */
  private finishIfDone(project: string): void {
    if (!this.queue(project) || this.entries(project).some((e) => e.state !== "skipped")) return;
    // No transaction: the heart calls in from inside its own (cardChanged), and Db.tx cannot be nested.
    this.d.db.run("DELETE FROM interview_entries WHERE project = ?", project);
    this.d.db.run("DELETE FROM interview_queues WHERE project = ?", project);
    this.d.publish(project);
    this.d.finished?.(project);
  }

  private changed(project: string): void {
    this.finishIfDone(project);
    this.d.publish(project);
    this.schedule(project);
  }

  /** Pump after the current synchronous work (the heart calls in from inside database transactions). */
  private schedule(project: string): void {
    void Promise.resolve().then(() => this.pump(project));
  }

  private summary(project: string): string {
    const entries = this.entries(project);
    const open = entries.filter((e) => e.state === "open").map((e) => e.card_id);
    const waiting = entries.filter((e) => e.state === "waiting").length;
    const queued = entries.filter((e) => e.state === "queued").length;
    const skipped = entries.filter((e) => e.state === "skipped").length;
    return [
      open.length > 0 ? `open ${open.join(", ")}` : "none open",
      waiting > 0 ? `${waiting} waiting for you` : null,
      `${queued} wait in the queue`,
      skipped > 0 ? `${skipped} skipped` : null,
    ]
      .filter((x) => x !== null)
      .join("; ")
      .concat(".");
  }
}
