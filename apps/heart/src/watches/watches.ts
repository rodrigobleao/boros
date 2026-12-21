import { randomUUID } from "node:crypto";
import {
  type Card,
  type LoggedEvent,
  parseWatchCondition,
  type Watch,
  WatchCondition,
  type WatchState,
  watchDuration,
} from "@boros/shared";
import { z } from "zod";
import type { Db } from "../db/database";
import { type GoalBoard, goalItems } from "./goal-view";

/** The name of the one event-log consumer that evaluates every watch and goal. */
export const WATCHES_CONSUMER = "watches";

/** A watch lives this long unless the head says otherwise (minutes). */
export const DEFAULT_WATCH_MINUTES = 24 * 60;
export const MAX_WATCH_MINUTES = 14 * 24 * 60;

/** How often the timer expires what is due, retries a delivery that failed and sends the chats a fresh list. */
export const WATCH_TIMER_MS = 30_000;

/** A turn or line nobody could be given for this long is given up, and said in the log: nothing retries for ever. */
export const DELIVERY_GIVE_UP_MS = 24 * 3_600_000;

/**
 * Two failed tries further apart than this are not one stretch of failing: the heart was not trying in between (it
 * was down, or the chat held the turn), so the day of DELIVERY_GIVE_UP_MS starts again at the later one.
 */
export const DELIVERY_RETRY_GAP_MS = 3_600_000;

const Strings = z.array(z.string());
const Times = z.record(z.string(), z.string().nullable());
const StatusData = z.object({ to: z.string() });

/** The statuses of a card inside a run: its merge can be recorded before the board says done. */
const IN_RUN: ReadonlySet<string> = new Set(["in_progress", "review", "merging"]);
/** The events of a card that say whether it is done, and the ones that say its status. */
const DONE_KINDS = ["card.merged", "card.status_changed"] as const;
const STATUS_KINDS = ["card.status_changed"] as const;
/** A project whose last watch or goal ended this recently still gets its (empty) list from the timer. */
export const RECENT_END_MS = 10 * 60_000;
const Spec = z.object({
  title: z.string().trim().min(1).max(200),
  minutes: z.number().int().min(1).max(MAX_WATCH_MINUTES).optional(),
});

interface Row {
  id: string;
  kind: "watch" | "goal";
  project: string;
  session: string;
  title: string;
  condition: string;
  cards: string;
  met: string;
  met_at: string;
  state: WatchState;
  after_seq: number;
  created_at: string;
  expires_at: string | null;
  resolved_at: string | null;
  delivered_at: string | null;
  summary: string | null;
  /** When the watch's turn was last handed to a chat, and which: what tells a turn the chat already holds. */
  sending_at: string | null;
  sending_chat: string | null;
  /** When the runtime refused that turn for quota: from then on it is the chat's quota pause that sends it. */
  paused_at: string | null;
  /** The first and the last failed try of the current stretch of failing deliveries. */
  failing_since: string | null;
  failed_at: string | null;
}

/** A row read through its schemas, with every card id in its canonical form. */
interface Parsed {
  condition: WatchCondition;
  cards: string[];
  /** The cards seen done, each with when (null when nothing recorded it). */
  met: Map<string, string | null>;
}

type Resolved = { ok: true; id: string } | { ok: false; error: string };

export interface WatchDeps {
  db: Db;
  now: () => Date;
  /**
   * The project's cards as the board shows them (queue place, start hold, stall, done time), read from the cache:
   * it must never ask the backend, since a listing is itself an event the goals refresh on.
   */
  cards: (project: string) => Card[];
  /**
   * What the scheduler says of the project's cards now: each card's own start hold, and the cards waiting in the
   * merge queue. Read from memory and the cache, like `cards`.
   */
  scheduler?: (project: string, cards: Card[]) => GoalBoard;
  /** The project's cards as the cache holds them, read at once. */
  cached: (project: string) => Card[];
  /** A card as the heart names it (`#12`, `repo#12`, an old `AREA-N` id), or why none matches. */
  resolve: (project: string, ref: string) => Resolved;
  /** The id a card has now, for an id it had before (ADR 0035). */
  canonical: (project: string, id: string) => string;
  /** Whether the watches consumer has read every event appended so far. */
  caughtUp: () => boolean;
  /**
   * Wakes the chat `chat` with one turn (the only model call a watch ever causes, and only when it fires). The chat
   * records the turn's message before its runtime answers. A turn the runtime refuses for quota joins what the chat
   * already waits to send again: `refused` is called before the chat keeps it, and the call resolves `"waiting"`.
   * A chat that cannot take a turn now for a quota pause of its own resolves `"busy"` with nothing written: neither
   * is a failure, and the timer comes back. Anything else that resolves is a turn the chat was given; a rejection
   * is one it may never have got.
   */
  wake: (
    project: string,
    chat: string,
    text: string,
    refused: () => void,
  ) => Promise<"waiting" | "busy" | undefined>;
  /** Whether the chat `chat` holds the heart's message `text`, recorded at `since` or later. */
  said: (chat: string, text: string, since: string) => boolean;
  /**
   * Where a turn the runtime refused for quota stands, for the message `text` handed to `chat` at `since`:
   * `waiting` while the chat still keeps it to send again, `sent` once the chat sent it again and was answered,
   * `lost` when the chat dropped it unsent (it was archived, or is gone).
   */
  paused: (chat: string, text: string, since: string) => "waiting" | "sent" | "lost";
  /** Resolves once the heart has its sessions back after a restart: no chat is spoken to before. */
  ready?: () => Promise<unknown>;
  /** Every id the card's events may carry: its own and the ones it had before (ADR 0035). */
  names: (project: string, id: string) => string[];
  /** The chat a watch or goal of `session` speaks in now: its own, or the project's Boros Head once that is gone. */
  chat: (project: string, session: string) => string;
  /**
   * A line in the chat `chat`, with no model turn. It only writes the database: it runs inside the transaction that
   * marks the line delivered, so the two happen together or not at all. What it returns tells the live clients, and
   * is called once that transaction is committed: a client never shows a line the database does not hold.
   */
  say: (project: string, chat: string, text: string) => () => void;
  /** The project's watches changed. */
  publish: (project: string, watches: Watch[]) => void;
  warn?: (message: string) => void;
}

const isDoneEvent = (e: LoggedEvent): boolean =>
  e.kind === "card.merged" || (e.kind === "card.status_changed" && e.data.to === "done");

export type CancelResult = "cancelled" | "already_cancelled" | "expired" | "deadline_passed" | "not_found";

/** A condition as one string: two registrations wait for the same thing when theirs are equal. */
function conditionKey(c: WatchCondition): string {
  if (c.type === "cards_done") return JSON.stringify([c.type, [...new Set(c.cards)].sort()]);
  if (c.type === "card_status") return JSON.stringify([c.type, c.card, c.status]);
  return JSON.stringify([c.type, c.runtime]);
}

/** The one line a goal ends with: how long it took. Null for anything else. */
function endSummary(kind: Row["kind"], title: string, state: string, ms: number): string | null {
  return kind === "goal" && state === "fired" ? `Goal "${title}" done in ${watchDuration(ms)}.` : null;
}

/**
 * Watches and goals (boros#797), evaluated by one consumer of the event log; state-rules.md has the state table. A
 * watch wakes a head with one turn when its condition holds; a goal is a pinned checklist of cards that updates from
 * the same events and ends with one line saying how long it took. Nothing here calls a model while one waits.
 */
export class Watches {
  private readonly inflight = new Map<string, Promise<void>>();
  /** The publish each project waits for. */
  private readonly publishing = new Map<string, Promise<void>>();
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly d: WatchDeps) {}

  /** Starts the timer: time is not an event, so it expires what is due and retries what failed to be delivered. */
  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), WATCH_TIMER_MS);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /**
   * Registers a watch. The same registration again (same chat, kind, title and condition, whatever id names its
   * cards) answers the one that exists: while that one is active, and also once it fired when the condition still
   * holds, since registering it anew would only tell the same fact a second time. So a replayed tool call never
   * doubles a watch, a wake-up or a goal's ending line. An unknown condition is refused with the valid ones.
   */
  create(spec: {
    project: string;
    session: string;
    title: string;
    condition: unknown;
    minutes?: number;
    goal?: boolean;
  }):
    | {
        ok: true;
        id: string;
        title: string;
        /** The registration answered a watch that was already there. */
        existing: boolean;
        /** That watch had already fired, and its condition still holds. */
        ended: boolean;
        /** The watch is new and was stored fired: its condition already held, so nothing waits and nothing is pinned. */
        fired: boolean;
      }
    | { ok: false; error: string } {
    const head = Spec.safeParse({ title: spec.title, minutes: spec.minutes });
    if (!head.success)
      return {
        ok: false,
        error: `Invalid watch: ${head.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`,
      };
    const parsed = parseWatchCondition(spec.condition);
    if (!parsed.ok) return parsed;
    if (spec.goal && parsed.condition.type !== "cards_done")
      return { ok: false, error: "A goal is a list of cards: use a cards_done condition." };
    const named = this.canonicalCondition(spec.project, parsed.condition);
    if (!named.ok) return named;
    const condition = named.condition;
    const kind = spec.goal ? "goal" : "watch";
    const key = conditionKey(condition);
    // Compared as conditions read today, never as stored text: a row saved under a card's old id is the same watch.
    const same = this.d.db
      .all<Row>(
        `SELECT * FROM watches WHERE project = ? AND session = ? AND kind = ? AND title = ?
           AND state IN ('active', 'fired') ORDER BY created_at DESC`,
        spec.project,
        spec.session,
        kind,
        head.data.title,
      )
      .filter((r) => {
        const p = this.parse(r);
        return p !== null && conditionKey(p.condition) === key;
      });
    const answer = (row: Row, ended: boolean) =>
      ({ ok: true, id: row.id, title: row.title, existing: true, ended, fired: false }) as const;
    const active = same.find((r) => r.state === "active");
    if (active) return answer(active, false);
    const now = this.d.now();
    const known = new Map(this.d.cached(spec.project).map((c) => [c.id, c]));
    const cards = condition.type === "cards_done" ? condition.cards : [];
    const met = new Map<string, string | null>();
    for (const id of cards) {
      const at = this.doneAt(spec.project, known.get(id));
      if (at !== undefined) met.set(id, at);
    }
    // Already true when registered: the consumer would never see the event that made it so.
    const already =
      condition.type === "cards_done"
        ? cards.every((c) => met.has(c))
        : condition.type === "card_status"
          ? known.get(condition.card)?.status === condition.status
          : false;
    const fired = already ? same.find((r) => r.state === "fired") : undefined;
    if (fired) return answer(fired, true);
    const id = randomUUID();
    const afterSeq = this.d.db.get<{ s: number }>("SELECT COALESCE(MAX(seq), 0) AS s FROM events")?.s ?? 0;
    const minutes = head.data.minutes ?? DEFAULT_WATCH_MINUTES;
    // One write: a registration that is already true is stored fired, never active first, so a crash cannot leave
    // it waiting for an event that will not come.
    this.d.db.run(
      `INSERT INTO watches(id, kind, project, session, title, condition, cards, met, met_at, state, after_seq,
         created_at, expires_at, resolved_at, summary)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      kind,
      spec.project,
      spec.session,
      head.data.title,
      JSON.stringify(condition),
      JSON.stringify(cards),
      JSON.stringify([...met.keys()]),
      JSON.stringify(Object.fromEntries(met)),
      already ? "fired" : "active",
      afterSeq,
      now.toISOString(),
      new Date(now.getTime() + minutes * 60_000).toISOString(),
      already ? now.toISOString() : null,
      already ? endSummary(kind, head.data.title, "fired", 0) : null,
    );
    void this.changed(spec.project);
    void this.deliverPending();
    return { ok: true, id, title: head.data.title, existing: false, ended: false, fired: already };
  }

  /**
   * When the card was done, null when it is done at a time nothing recorded, undefined when it is not done. The
   * board decides; for a card inside a run the event log does, since a merge is recorded before the board says done
   * and a watch registered in between starts after that event and would never read it.
   */
  private doneAt(project: string, card: Card | undefined): string | null | undefined {
    if (!card) return undefined;
    if (card.status === "done") return card.doneAt ?? null;
    if (!IN_RUN.has(card.status)) return undefined;
    const names = [...new Set([card.id, ...this.d.names(project, card.id)])];
    const last = this.d.db.get<{ kind: string; at: string; data: string }>(
      `SELECT kind, at, data FROM events
        WHERE project = ? AND card IN (${names.map(() => "?").join(", ")})
          AND kind IN ('card.merged', 'card.status_changed')
        ORDER BY seq DESC LIMIT 1`,
      project,
      ...names,
    );
    if (!last) return undefined;
    if (last.kind === "card.merged") return last.at;
    let data: unknown;
    try {
      data = JSON.parse(last.data);
    } catch {
      return undefined;
    }
    const to = StatusData.safeParse(data);
    return to.success && to.data.to === "done" ? last.at : undefined;
  }

  /**
   * Cancels an active watch of the project. A repeat says it was already cancelled. One past its deadline is no
   * longer the caller's to cancel: it expires, or, while events recorded before the deadline are still unread, it is
   * left to them (one of them may have fired it in time).
   */
  cancel(project: string, id: string): CancelResult {
    const row = this.row(id);
    if (!row || row.project !== project) return "not_found";
    if (row.state === "cancelled") return "already_cancelled";
    if (row.state !== "active") return "not_found";
    if (this.pastDeadline(row, this.d.now())) {
      if (!this.d.caughtUp()) return "deadline_passed";
      this.expire(row);
      void this.changed(project);
      void this.deliverPending();
      return "expired";
    }
    this.transition(row, "cancelled", this.d.now());
    void this.changed(project);
    return "cancelled";
  }

  /** The project's active watches and goals: one that ended leaves the list, and its chat line or turn tells it. */
  list(project: string): Watch[] {
    const rows = this.d.db.all<Row>(
      "SELECT * FROM watches WHERE project = ? AND state = 'active' ORDER BY created_at",
      project,
    );
    if (rows.length === 0) return [];
    const cards = this.board(project);
    const scheduler = rows.some((r) => r.kind === "goal") ? this.scheduler(project, cards) : {};
    return rows.flatMap((row) => {
      const view = this.view(row, cards, scheduler);
      return view ? [view] : [];
    });
  }

  /**
   * Sends the project's chats its list, at the end of the current burst of events: a reconcile or a merge that
   * records many costs one read of the board, not one each.
   */
  changed(project: string): Promise<void> {
    const pending = this.publishing.get(project);
    if (pending) return pending;
    const done = new Promise<void>((resolve) => {
      setImmediate(() => {
        this.publishing.delete(project);
        try {
          this.d.publish(project, this.list(project));
        } catch (e) {
          this.d.warn?.(`watches: publishing ${project} failed: ${String(e)}`);
        }
        resolve();
      });
    });
    this.publishing.set(project, done);
    return done;
  }

  private board(project: string): Card[] {
    try {
      return this.d.cards(project);
    } catch (e) {
      this.d.warn?.(`watches: the board of ${project} could not be read: ${String(e)}`);
      return this.d.cached(project);
    }
  }

  private scheduler(project: string, cards: Card[]): GoalBoard {
    try {
      return this.d.scheduler?.(project, cards) ?? {};
    } catch (e) {
      this.d.warn?.(`watches: the scheduler's view of ${project} could not be read: ${String(e)}`);
      return {};
    }
  }

  /** The event-log handler: evaluates every active watch against the event. Idempotent. */
  async handle(event: LoggedEvent): Promise<void> {
    const touched = new Set<string>();
    for (const row of this.active()) {
      if (event.seq <= row.after_seq) continue;
      const p = this.parse(row);
      if (!p) continue;
      // The event's own time decides: a merge recorded before the deadline counts however late it is read.
      if (row.expires_at && Date.parse(event.at) > Date.parse(row.expires_at)) {
        this.expire(row);
        touched.add(row.project);
        continue;
      }
      if (this.watching(row, event)) touched.add(row.project);
      if (this.holds(row, p, event)) {
        this.transition(row, "fired", new Date(event.at));
        touched.add(row.project);
      }
    }
    for (const project of touched) void this.changed(project);
    void this.deliverPending();
  }

  /**
   * One timer step: expire what is due, start delivering what waits, send the chats their lists. The lists never
   * wait for a delivery: a watch's turn can take minutes, and what a goal shows changes meanwhile.
   */
  async tick(): Promise<void> {
    try {
      this.sweep();
      const delivering = this.deliverPending();
      // A list that just lost its last entry is sent for a while too: a chat that read the entry a moment before it
      // ended, and was not listening yet when the list said so, is corrected by the next step instead of never.
      const projects = this.d.db.all<{ project: string }>(
        `SELECT DISTINCT project FROM watches
          WHERE state = 'active' OR (state != 'cancelled' AND delivered_at IS NULL)
             OR COALESCE(delivered_at, resolved_at) >= ?`,
        new Date(this.d.now().getTime() - RECENT_END_MS).toISOString(),
      );
      // What a goal shows can change with no event of its own (a hold, a stall): the chats get it again.
      await Promise.all(projects.map(({ project }) => this.changed(project)));
      await delivering;
    } catch (e) {
      this.d.warn?.(`watches: the timer failed: ${String(e)}`);
    }
  }

  /** Expires the watches past their deadline, once every event before now has been read. */
  sweep(): void {
    if (!this.d.caughtUp()) return;
    const now = this.d.now();
    const touched = new Set<string>();
    for (const row of this.active())
      if (this.pastDeadline(row, now)) {
        this.expire(row);
        touched.add(row.project);
      }
    for (const project of touched) void this.changed(project);
  }

  /** Delivers what fired or expired and was not delivered yet; a failure leaves it for the next try. */
  deliverPending(): Promise<void> {
    const pending = (): Row[] =>
      this.d.db.all<Row>(
        "SELECT * FROM watches WHERE state IN ('fired', 'expired') AND delivered_at IS NULL",
      );
    for (const { id } of pending()) {
      if (this.inflight.has(id)) continue;
      const p = Promise.resolve()
        // After a restart the chats' sessions come back first: a turn sent before would start a second head.
        .then(() => this.d.ready?.())
        .then(() => {
          const row = this.row(id);
          return row && row.state !== "active" && row.delivered_at === null
            ? this.deliverOne(row)
            : undefined;
        })
        .catch((e: unknown) => this.d.warn?.(`watches: delivering ${id} failed: ${String(e)}`))
        .finally(() => this.inflight.delete(id));
      this.inflight.set(id, p);
    }
    return this.settled();
  }

  /**
   * One delivery, with what a failure does. A failed try is tried again by the timer; only a delivery that kept
   * failing for a day of tries is given up. That day is counted from the first failed try of the stretch, never from
   * when the watch resolved: a watch that resolved long ago (the heart was down, its turn waited for quota) is owed
   * its whole day of tries like any other.
   */
  private deliverOne(row: Row): Promise<void> {
    const failed = (e: unknown): void => {
      const now = this.d.now();
      const last = row.failed_at ? Date.parse(row.failed_at) : Number.NaN;
      const running = row.failing_since !== null && now.getTime() - last <= DELIVERY_RETRY_GAP_MS;
      const since = running && row.failing_since ? row.failing_since : now.toISOString();
      if (now.getTime() - Date.parse(since) < DELIVERY_GIVE_UP_MS) {
        this.d.db.run(
          "UPDATE watches SET failing_since = ?, failed_at = ? WHERE id = ?",
          since,
          now.toISOString(),
          row.id,
        );
        this.d.warn?.(`watches: delivering ${row.id} failed, retrying: ${String(e)}`);
        return;
      }
      // The id only: a title is the head's free text, and has no place in the log.
      this.d.warn?.(`watches: gave up delivering ${row.kind} ${row.id} after a day: ${String(e)}`);
      this.delivered(row.id);
    };
    return Promise.resolve()
      .then(() => this.deliver(row))
      .then((done) => {
        if (done) this.delivered(row.id);
      }, failed);
  }

  private delivered(id: string): void {
    this.d.db.run(
      "UPDATE watches SET delivered_at = ? WHERE id = ? AND delivered_at IS NULL",
      this.d.now().toISOString(),
      id,
    );
  }

  /** Resolves when every delivery and every publish under way has ended. */
  async settled(): Promise<void> {
    while (this.inflight.size > 0 || this.publishing.size > 0)
      await Promise.allSettled([...this.inflight.values(), ...this.publishing.values()]);
  }

  /** Whether the chat now holds what the row has to say: false while its turn waits in the chat's quota pause. */
  private async deliver(row: Row): Promise<boolean> {
    const line =
      row.state === "expired"
        ? `${row.kind === "goal" ? "Goal" : "Watch"} "${row.title}" expired before its condition held.`
        : row.kind === "goal"
          ? (row.summary ?? `Goal "${row.title}" done.`)
          : null;
    if (line !== null) {
      const chat = this.d.chat(row.project, row.session);
      let tell: () => void = () => {};
      // The line and its mark in one transaction: a crash between them can neither lose the line nor repeat it.
      this.d.db.tx(() => {
        tell = this.d.say(row.project, chat, line);
        this.delivered(row.id);
      });
      // Only what is committed is shown: a transaction that failed told no client, so its retry shows one line.
      try {
        tell();
      } catch (e) {
        this.d.warn?.(`watches: the line of ${row.id} is stored but could not be shown live: ${String(e)}`);
      }
      // The list again, now that the chat holds the line: the list that dropped the entry may have left before it
      // (a delivery that waited for the sessions or for a retry), and a chat still reading its messages asks for
      // them again on each list, so the one sent after the line is the one that brings it.
      void this.changed(row.project);
      return true;
    }
    const p = this.parse(row);
    if (!p) return true;
    const text = this.wakeText(row, p.condition);
    if (row.sending_at && row.sending_chat) {
      if (row.paused_at) {
        // The runtime refused the turn for quota and the chat kept it to send again: the chat's pause decides.
        const where = this.d.paused(row.sending_chat, text, row.sending_at);
        if (where === "waiting") return false;
        if (where === "sent") return true;
        // Dropped unsent (the chat was archived or is gone): no head ever got it, so it is sent anew below.
      } else if (this.d.said(row.sending_chat, text, row.sending_at)) {
        // The chat already holds this turn's message: a heart that stopped before marking it (or a turn that failed
        // after the chat took it) sends nothing again. The chat owns the turn from the moment it records the message.
        return true;
      }
    }
    const chat = this.d.chat(row.project, row.session);
    const at = this.d.now().toISOString();
    // Stored before the turn: what the next try compares the chat's messages with.
    this.d.db.run(
      "UPDATE watches SET sending_at = ?, sending_chat = ?, paused_at = NULL WHERE id = ?",
      at,
      chat,
      row.id,
    );
    const turn = await this.d.wake(row.project, chat, text, () =>
      // Before the chat keeps the refused turn: a heart that stops in between sends it anew, never loses it.
      this.d.db.run("UPDATE watches SET paused_at = ? WHERE id = ?", this.d.now().toISOString(), row.id),
    );
    // Waiting in the chat's quota pause, or the chat was busy with it: not delivered yet, and not a failure.
    if (turn !== undefined) return false;
    // A turn the chat refused before recording its message (its runtime would not resume the session) reached no
    // one, however it ended: only a message the chat holds is a delivered turn.
    if (!this.d.said(chat, text, at)) throw new Error(`the chat ${chat} did not take the turn`);
    return true;
  }

  private active(): Row[] {
    return this.d.db.all<Row>("SELECT * FROM watches WHERE state = 'active' ORDER BY created_at");
  }

  private row(id: string): Row | undefined {
    return this.d.db.get<Row>("SELECT * FROM watches WHERE id = ?", id);
  }

  private pastDeadline(row: Row, at: Date): boolean {
    return row.expires_at !== null && Date.parse(row.expires_at) <= at.getTime();
  }

  /** The row through its schemas, as it reads today; one that does not read is told and skipped, never guessed at. */
  private parse(row: Row): Parsed | null {
    try {
      const canon = (id: string): string => this.d.canonical(row.project, id);
      const stored = WatchCondition.parse(JSON.parse(row.condition));
      const condition: WatchCondition =
        stored.type === "cards_done"
          ? { ...stored, cards: [...new Set(stored.cards.map(canon))] }
          : stored.type === "card_status"
            ? { ...stored, card: canon(stored.card) }
            : stored;
      const cards = [...new Set(Strings.parse(JSON.parse(row.cards)).map(canon))];
      const times = Times.parse(JSON.parse(row.met_at));
      const met = new Map<string, string | null>();
      for (const id of Strings.parse(JSON.parse(row.met))) met.set(canon(id), times[id] ?? null);
      return { condition, cards, met };
    } catch (e) {
      this.d.warn?.(`watches: watch ${row.id} is unreadable and skipped: ${String(e)}`);
      return null;
    }
  }

  /** The condition with each card named by the heart's own id. */
  private canonicalCondition(
    project: string,
    c: WatchCondition,
  ): { ok: true; condition: WatchCondition } | { ok: false; error: string } {
    if (c.type === "cards_done") {
      const ids: string[] = [];
      const errors: string[] = [];
      for (const ref of c.cards) {
        const r = this.d.resolve(project, ref);
        if (r.ok) ids.push(r.id);
        else errors.push(`${ref}: ${r.error}`);
      }
      return errors.length > 0
        ? { ok: false, error: `Unknown card: ${errors.join("; ")}` }
        : { ok: true, condition: { type: "cards_done", cards: [...new Set(ids)] } };
    }
    if (c.type === "card_status") {
      const r = this.d.resolve(project, c.card);
      return r.ok
        ? { ok: true, condition: { ...c, card: r.id } }
        : { ok: false, error: `Unknown card: ${c.card}: ${r.error}` };
    }
    return { ok: true, condition: c };
  }

  /** Whether the event can change what a goal shows: its project's events, and the board listings of the project. */
  private watching(row: Row, event: LoggedEvent): boolean {
    if (row.kind !== "goal") return false;
    return (
      event.project === row.project || (event.kind === "board.listed" && event.data.project === row.project)
    );
  }

  /**
   * Evaluates the condition on `event`. A `cards_done` keeps its progress in `met`: a card's own events add it (a
   * merge, a move to done) and remove it (any other move), and a listing of the board levels the progress with the
   * board (see `level`).
   */
  private holds(row: Row, p: Parsed, event: LoggedEvent): boolean {
    const c = p.condition;
    const card = event.card ? this.d.canonical(row.project, event.card) : null;
    if (c.type === "cards_done") {
      const before = JSON.stringify([...p.met]);
      if (event.project === row.project && card && p.cards.includes(card)) {
        if (isDoneEvent(event)) {
          if (!p.met.has(card)) p.met.set(card, event.at);
        } else if (event.kind === "card.status_changed") p.met.delete(card);
      }
      if (event.kind === "board.listed" && event.data.project === row.project) this.level(row, p, event);
      if (JSON.stringify([...p.met]) !== before)
        this.d.db.run(
          "UPDATE watches SET met = ?, met_at = ? WHERE id = ?",
          JSON.stringify([...p.met.keys()]),
          JSON.stringify(Object.fromEntries(p.met)),
          row.id,
        );
      return p.cards.every((x) => p.met.has(x));
    }
    if (c.type === "card_status") {
      if (event.kind === "card.status_changed")
        return event.project === row.project && card === c.card && event.data.to === c.status;
      // A status can reach the board with no event of its own (a listing that read it changed): the listing tells.
      if (event.kind !== "board.listed" || event.data.project !== row.project) return false;
      if (this.relisted(row.project, event) || this.laterEvent(row.project, c.card, event, STATUS_KINDS))
        return false;
      return this.d.cached(row.project).find((x) => x.id === c.card)?.status === c.status;
    }
    return event.kind === "quota.reset" && event.data.runtime === c.runtime;
  }

  /**
   * Levels a goal's or watch's progress with the board a listing just read: a card can change on the board with no
   * event of its own (it left the listing and came back, done or open). Each card is done or not as a registration
   * would read it now (`doneAt`): done on the board, or inside a run whose merge is the last thing recorded; a card
   * the board no longer holds is not known done.
   *
   * The board is read as it is now, so only what the listing itself saw is taken from it. A listing read late (a
   * replay after a restart) is followed by other events: when a later listing of the project is recorded, this one
   * is left to it (the cache is what the last listing saw), and a card with a later event of its own is left to that
   * event, read in its order. So a card reopened since never takes back a merge that was recorded in time.
   */
  private level(row: Row, p: Parsed, event: LoggedEvent): void {
    if (this.relisted(row.project, event)) return;
    const known = new Map(this.d.cached(row.project).map((x) => [x.id, x]));
    for (const id of p.cards) {
      if (this.laterEvent(row.project, id, event, DONE_KINDS)) continue;
      const at = this.doneAt(row.project, known.get(id));
      if (at === undefined) p.met.delete(id);
      else if (!p.met.has(id)) p.met.set(id, at ?? event.at);
    }
  }

  /** Whether a later listing of the project's board is recorded: the cache is what that one saw. */
  private relisted(project: string, event: LoggedEvent): boolean {
    return (
      this.d.db.get<{ seq: number }>(
        `SELECT seq FROM events
          WHERE seq > ? AND kind = 'board.listed' AND json_extract(data, '$.project') = ? LIMIT 1`,
        event.seq,
        project,
      ) !== undefined
    );
  }

  /** Whether the card has an event of its own (one of `kinds`) recorded after `event`, under any id it had. */
  private laterEvent(project: string, id: string, event: LoggedEvent, kinds: readonly string[]): boolean {
    const names = [...new Set([id, ...this.d.names(project, id)])];
    return (
      this.d.db.get<{ seq: number }>(
        `SELECT seq FROM events
          WHERE seq > ? AND project = ? AND card IN (${names.map(() => "?").join(", ")})
            AND kind IN (${kinds.map(() => "?").join(", ")})
          LIMIT 1`,
        event.seq,
        project,
        ...names,
        ...kinds,
      ) !== undefined
    );
  }

  private expire(row: Row): void {
    this.transition(row, "expired", new Date(row.expires_at ?? this.d.now().toISOString()));
  }

  /** The one place a watch leaves `active`: guarded, so a repeat or a late request changes nothing. */
  private transition(row: Row, state: "fired" | "expired" | "cancelled", at: Date): void {
    const summary = endSummary(row.kind, row.title, state, at.getTime() - Date.parse(row.created_at));
    this.d.db.run(
      `UPDATE watches SET state = ?, resolved_at = ?, summary = ?,
         delivered_at = CASE WHEN ? = 'cancelled' THEN ? ELSE NULL END
       WHERE id = ? AND state = 'active'`,
      state,
      at.toISOString(),
      summary,
      state,
      at.toISOString(),
      row.id,
    );
  }

  private wakeText(row: Row, c: WatchCondition): string {
    const what =
      c.type === "cards_done"
        ? `cards ${c.cards.join(", ")} are done`
        : c.type === "card_status"
          ? `${c.card} is ${c.status}`
          : `the ${c.runtime} quota window reset`;
    return `Watch "${row.title}" fired: ${what}.`;
  }

  private view(row: Row, cards: Card[], scheduler: GoalBoard): Watch | null {
    const p = this.parse(row);
    if (!p) return null;
    const items = row.kind === "goal" ? goalItems(p.cards, cards, p.met, scheduler) : [];
    return {
      id: row.id,
      kind: row.kind,
      project: row.project,
      session: row.session,
      title: row.title,
      condition: p.condition,
      createdAt: row.created_at,
      expiresAt: row.expires_at,
      items,
    };
  }
}
