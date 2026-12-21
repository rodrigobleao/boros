import { randomUUID } from "node:crypto";
import type { SessionInfo } from "@boros/shared";
import type { Heart } from "../heart";
import { perHeart, registerHeartModule } from "./registry";

/**
 * What the user asks a Head is never lost to a restart (boros#1717, ADR 0118). Each user message is a row of
 * `head_messages` with the state of its answer:
 *
 * - `stored`: it arrived while an update that ends Head sessions held new Head turns; it is answered after the restart
 *   (or at once, when the update does not restart after all).
 * - `running`: its turn runs.
 * - `interrupted`: its turn did not finish (an update, a crash, a replaced supervisor); boot marks it so.
 * - `resumed`: it is being taken up again, in the same chat with its history, once its stored batches are finished.
 * - `answered`: its turn ended and the Head's answer reached the chat.
 * - `failed`: it ended without an answer (the turn failed, its chat was archived, or it was cut again and again).
 */
export type HeadMessageState = "stored" | "running" | "interrupted" | "resumed" | "answered" | "failed";

/** Who sent the message: the user, or the heart (a turn of its own held during an update). */
export type HeadMessageOrigin = "user" | "heart";

/** The transitions allowed (the ADR's table); any other move is refused, so a duplicate or late one changes nothing. */
export const HEAD_MESSAGE_TRANSITIONS: Readonly<Record<HeadMessageState, readonly HeadMessageState[]>> = {
  stored: ["resumed"],
  running: ["answered", "failed", "interrupted"],
  interrupted: ["resumed"],
  resumed: ["answered", "failed", "interrupted"],
  answered: [],
  failed: [],
};

/** How many times one message is taken up again; a message cut once more ends failed and says so. */
export const MAX_RESUMES = 2;

export interface HeadMessageRow {
  id: string;
  session_id: string;
  project: string | null;
  text: string;
  state: HeadMessageState;
  origin: HeadMessageOrigin;
  attempts: number;
  reason: string | null;
  created_at: string;
}

/** What the chat says when a message is taken up again. */
export const RESUMING_NOTE =
  "boros restarted while it answered your message: it is resuming your request now, and finishes first what it had started.";
export const STORED_NOTE =
  "boros is restarting for an update: your message is stored, and boros answers it here after the restart.";
export const ANSWERING_STORED_NOTE = "boros is answering the message you sent while it restarted.";
export const RELEASED_NOTE = "The update did not restart boros after all: it is answering your message now.";
const CUT_AGAIN = `boros restarted again while it resumed your message (${MAX_RESUMES} times): it was not answered. Send it again.`;

/**
 * This process's view: whether Head turns are held, how many run, the messages whose turn runs here, and the turns a
 * kept supervisor ran across the restart (by chat, with the messages they answer), which carryOn finishes.
 */
const turns = perHeart(() => ({
  held: false,
  running: 0,
  live: new Set<string>(),
  carried: new Map<string, Set<string>>(),
}));

export class HeartHeadResume {
  /** Head turns under way in this process: an update that ends Head sessions waits for them. */
  headTurnsUnderWay(this: Heart): number {
    return turns(this).running;
  }

  /** Whether new Head turns are held for an update that ends Head sessions. */
  headTurnsHeld(this: Heart): boolean {
    return turns(this).held;
  }

  /**
   * Hold new Head turns while an update that ends Head sessions waits, or let them start again. Released without a
   * restart, the messages stored meanwhile and those whose turn the update cut are taken up at once.
   */
  holdHeadTurns(this: Heart, held: boolean): void {
    const state = turns(this);
    if (state.held === held) return;
    state.held = held;
    if (!held) this.reclaimHeadMessages(new Set(), "released");
  }

  /** A turn starts: counted, and its message (if any) known to run in this process. */
  headTurnStarted(this: Heart, message: string | undefined): void {
    const state = turns(this);
    state.running++;
    if (message) state.live.add(message);
  }

  /**
   * A Head turn a kept supervisor ran across the restart, which carryOn now awaits: it counts as under way (the
   * update waits for it) and the messages it answers are never taken up a second time.
   */
  reattachedTurnStarted(this: Heart, sessionId: string): void {
    const state = turns(this);
    if (state.carried.has(sessionId)) return;
    state.carried.set(sessionId, new Set());
    state.running++;
  }

  headTurnEnded(this: Heart, message: string | undefined): void {
    const state = turns(this);
    state.running = Math.max(0, state.running - 1);
    if (message) state.live.delete(message);
  }

  /** Record a message sent to a Head, in its first state. */
  recordHeadMessage(
    this: Heart,
    info: Pick<SessionInfo, "id" | "project">,
    text: string,
    origin: HeadMessageOrigin,
    state: "running" | "stored",
  ): string {
    const id = randomUUID();
    const at = this.now().toISOString();
    this.d.db.run(
      `INSERT INTO head_messages (id, session_id, project, text, state, origin, attempts, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)`,
      id,
      info.id,
      info.project,
      text,
      state,
      origin,
      at,
      at,
    );
    return id;
  }

  /**
   * A message that arrives while Head turns are held: stored for after the restart. The user's message is kept in
   * the chat, which says where its answer will come.
   */
  storeHeadMessage(
    this: Heart,
    info: Pick<SessionInfo, "id" | "project">,
    text: string,
    origin: HeadMessageOrigin,
  ): string {
    const id = this.recordHeadMessage(info, text, origin, "stored");
    if (origin === "user") {
      this.sessionMessage(info.project, info.id, text, "user");
      this.sessionMessage(info.project, info.id, STORED_NOTE);
    }
    return id;
  }

  /**
   * Move a message to `to`, only from a state the table allows: a duplicate or late move finds it elsewhere and
   * changes nothing. True when it moved.
   */
  moveHeadMessage(this: Heart, id: string, to: HeadMessageState, reason?: string): boolean {
    const from = (Object.keys(HEAD_MESSAGE_TRANSITIONS) as HeadMessageState[]).filter((s) =>
      HEAD_MESSAGE_TRANSITIONS[s].includes(to),
    );
    if (from.length === 0) return false;
    const moved = this.d.db.get<{ id: string }>(
      `UPDATE head_messages SET state = ?, reason = COALESCE(?, reason), updated_at = ?,
         attempts = attempts + ?
       WHERE id = ? AND state IN (${from.map(() => "?").join(", ")}) RETURNING id`,
      to,
      reason ?? null,
      this.now().toISOString(),
      to === "resumed" ? 1 : 0,
      id,
      ...from,
    );
    return moved !== undefined;
  }

  headMessage(this: Heart, id: string): HeadMessageRow | undefined {
    return this.d.db.get<HeadMessageRow>("SELECT * FROM head_messages WHERE id = ?", id);
  }

  /**
   * At boot, right after the supervisor's sessions are attached again (or when a hold ends without a restart): every
   * message whose turn is not running any more is marked interrupted, the chat is told at once, and each one is taken
   * up again in the background. `turning` holds the sessions whose turn still runs (the kept supervisor's): theirs
   * stay running, and carryOn settles them when the turn ends.
   */
  reclaimHeadMessages(this: Heart, turning: Set<string>, why: "boot" | "released" = "boot"): void {
    const { live, carried } = turns(this);
    const cut = this.d.db.all<HeadMessageRow>(
      "SELECT * FROM head_messages WHERE state IN ('running', 'resumed') ORDER BY created_at",
    );
    for (const row of cut) {
      if (live.has(row.id)) continue;
      if (turning.has(row.session_id) || carried.has(row.session_id)) {
        // Its turn still runs in the kept supervisor: carryOn settles it, and no later reclaim takes it up.
        const answers = carried.get(row.session_id) ?? new Set<string>();
        carried.set(row.session_id, answers);
        answers.add(row.id);
        live.add(row.id);
        continue;
      }
      if (row.state === "resumed" && row.attempts >= MAX_RESUMES) {
        if (this.moveHeadMessage(row.id, "failed", "cut again while it resumed") && row.origin === "user")
          this.chatNote(row, CUT_AGAIN);
        continue;
      }
      this.moveHeadMessage(row.id, "interrupted", why === "boot" ? "boros restarted" : "the update was cut");
    }
    const waiting = this.d.db.all<HeadMessageRow>(
      "SELECT * FROM head_messages WHERE state IN ('interrupted', 'stored') ORDER BY created_at",
    );
    for (const row of waiting) {
      if (row.origin === "user")
        this.chatNote(
          row,
          why === "released" ? RELEASED_NOTE : row.state === "stored" ? ANSWERING_STORED_NOTE : RESUMING_NOTE,
        );
      // Its stored batches are claimed now, so the boot's own batch resumption leaves them to this message.
      const batches = this.sessionBatchesLeft(row.session_id);
      for (const id of batches) this.liveBatches.add(id);
      this.inBackground(
        this.resumeHeadMessage(row.id, batches),
        `taking up a message of chat ${row.session_id}`,
      );
    }
  }

  /**
   * The turn a kept supervisor ran across the restart ended: the messages it answered (and only those, never one a
   * later turn of the chat runs) are answered, or taken up again.
   */
  settleReattachedTurn(this: Heart, sessionId: string, failed: boolean): void {
    const state = turns(this);
    const answers = state.carried.get(sessionId);
    if (!answers) return;
    state.carried.delete(sessionId);
    state.running = Math.max(0, state.running - 1);
    for (const id of answers) {
      state.live.delete(id);
      if (!failed) this.moveHeadMessage(id, "answered");
      else if (this.moveHeadMessage(id, "interrupted", "its turn failed across the restart"))
        this.inBackground(
          this.resumeHeadMessage(id, this.sessionBatchesLeft(sessionId)),
          `taking up a message of chat ${sessionId}`,
        );
    }
  }

  /**
   * Take a message up again, once: claimed first (a second claim finds it resumed and does nothing), then its stored
   * batches are finished (each waits for card recovery only when it names a card), then the Head answers from their
   * results, in the same chat with its history.
   */
  async resumeHeadMessage(this: Heart, id: string, batches: string[]): Promise<void> {
    const row = this.headMessage(id);
    if (!row || !this.moveHeadMessage(id, "resumed")) {
      for (const b of batches) this.liveBatches.delete(b);
      return;
    }
    try {
      for (const batch of batches) {
        if (this.batchNamesCards(batch) && this.recovering) await this.recovering;
        await this.resumeBatch(batch);
      }
      const info = this.sessions.get(row.session_id);
      if (!info || info.chat?.archivedAt || (info.kind !== "head" && info.kind !== "global")) {
        this.moveHeadMessage(id, "failed", "its chat is closed");
        return;
      }
      const head = info.kind === "global" ? this.head(null) : this.reviveChat(row.session_id);
      // What the turn's actions did reaches the Head in its facts, not in the chat: the chat already shows each result.
      // The batches finished above told theirs through resumeBatch; the others' are told here.
      const results = this.turnResults(row.session_id, row.created_at, batches);
      if (results.length > 0)
        this.headNotes.set(head.id, [...(this.headNotes.get(head.id) ?? []), ...results]);
      const acted = results.length > 0 || batches.length > 0;
      // Already in the chat as the user's: the heart hands it over.
      const text =
        row.origin === "heart"
          ? row.text
          : row.state === "stored"
            ? storedText(row.text)
            : resumeText(row.text, acted);
      await this.headTurn(head, text, "heart", { message: id });
    } catch (e) {
      if (
        this.moveHeadMessage(id, "failed", e instanceof Error ? e.message : String(e)) &&
        row.origin === "user"
      )
        this.chatNote(row, "boros could not take your message up again after the restart: send it again.");
      throw e;
    } finally {
      for (const b of batches) this.liveBatches.delete(b);
    }
  }

  /** The batches of a chat a restart left unfinished, oldest first. */
  sessionBatchesLeft(this: Heart, sessionId: string): string[] {
    return this.d.db
      .all<{ id: string }>(
        `SELECT id FROM head_batches b WHERE session_id = ? AND (settled = 0 OR EXISTS (
           SELECT 1 FROM head_actions a WHERE a.batch = b.id AND a.state IN ('running', 'waiting')))
         ORDER BY rowid`,
        sessionId,
      )
      .map((r) => r.id)
      .filter((id) => !this.liveBatches.has(id));
  }

  /** What the actions a chat sent since a message did, for the Head that answers it; `except`'s batches left out. */
  turnResults(this: Heart, sessionId: string, since: string, except: string[] = []): string[] {
    return this.d.db
      .all<{ batch: string; name: string; state: string; result: string | null }>(
        `SELECT a.batch, a.name, a.state, a.result FROM head_actions a JOIN head_batches b ON b.id = a.batch
         WHERE b.session_id = ? AND b.created_at >= ? ORDER BY b.rowid, a.position`,
        sessionId,
        since,
      )
      .filter((a) => !except.includes(a.batch))
      .map((a) =>
        a.state === "waiting"
          ? `${a.name}: waits for the user's confirmation`
          : a.state === "done"
            ? (a.result ?? `${a.name} done`)
            : (a.result ?? `${a.name}: ${a.state.replace("_", " ")}`),
      );
  }

  /** A note of the heart's in a message's chat. */
  chatNote(this: Heart, row: Pick<HeadMessageRow, "project" | "session_id">, text: string): void {
    if (this.sessions.get(row.session_id)) this.sessionMessage(row.project, row.session_id, text);
  }
}

/**
 * The heart's message to a Head whose answer a restart cut: the user's message, and whether its actions ran (their
 * results are in the turn's facts).
 */
export function resumeText(message: string, acted: boolean): string {
  const done = acted
    ? 'What your actions for it did is under "Results of your actions" in the facts: they are finished, do not send them again. Answer from those results.'
    : "None of your actions for it had started.";
  return `[boros restarted while you answered the user's message below; this is not a new message]\n\nThe user's message:\n${message}\n\n${done}\n\nAnswer the user's message now.`;
}

/** The heart's message to a Head for a message the user sent while boros restarted. */
export function storedText(message: string): string {
  return `[boros restarted for an update while the user sent the message below; it is in the chat above]\n\nThe user's message:\n${message}\n\nAnswer it now.`;
}

declare module "./registry" {
  interface HeartMethods extends HeartHeadResume {}
}

registerHeartModule(HeartHeadResume);
