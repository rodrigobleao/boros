import { EventSubject, type NewEvent } from "@boros/shared";
import type { Hub } from "../core/hub";
import type { Db } from "../db/database";
import type { EventLog } from "./log";

export interface SystemEventsDeps {
  db: Db;
  log: EventLog;
  warn: (message: string) => void;
}

/** The result of a command: `refuse` marks a reply that says why nothing was done. */
export type Refuse = (reply: string) => string;

type CommandEvent = Extract<NewEvent, { kind: "command.run" }>;

/**
 * Records what happened to boros as a whole in the event log. Recording never breaks the operation it reports: an
 * event that cannot be stored is logged and dropped.
 */
export class SystemEvents {
  /** Ids of the user messages already recorded, so two chats at once never record the same one. */
  private readonly claimed = new Set<string>();

  constructor(private readonly d: SystemEventsDeps) {}

  record(event: NewEvent): void {
    try {
      this.d.log.append(event);
    } catch (e) {
      this.d.warn(`could not record the ${event.kind} event: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /**
   * Record `event` only when `state` differs from the one last recorded under `key`, which survives a restart.
   * With `initial`, that state needs no event when nothing was recorded yet.
   */
  recordChange(key: string, state: string, event: NewEvent, initial?: string): void {
    const stored = `events.${key}`;
    if ((this.d.db.kvGet(stored) ?? initial) === state) return;
    this.d.db.kvSet(stored, state);
    this.record(event);
  }

  /** Run a command and record it with its result; an error is recorded and thrown on. */
  async command(
    subject: Pick<CommandEvent, "project" | "actor"> & { command: CommandEvent["data"]["command"] },
    run: (refuse: Refuse, about: (card: string) => void) => Promise<string>,
  ): Promise<string> {
    const { project, actor, command } = subject;
    let card: string | null = null;
    let result: CommandEvent["data"]["result"] = "ok";
    const done = () => this.record({ kind: "command.run", project, card, actor, data: { command, result } });
    try {
      const reply = await run(
        (why) => {
          result = "refused";
          return why;
        },
        (id) => {
          card = EventSubject.shape.card.safeParse(id).success ? id : null;
        },
      );
      done();
      return reply;
    } catch (e) {
      result = "failed";
      done();
      throw e;
    }
  }

  /**
   * Run `send`, recording the first user message it adds to the chat of `session`: its id, never its text. Nothing is
   * recorded when it adds none.
   */
  async userMessage<T>(
    hub: Hub,
    session: { id: string; project: string | null; cardId: string | null },
    send: () => Promise<T>,
  ): Promise<T> {
    const stop = hub.subscribe("*", (msg) => {
      if (msg.type !== "chat.message") return;
      const { id, sessionId, role } = msg.message;
      if (sessionId !== session.id || role !== "user" || this.claimed.has(id)) return;
      this.claimed.add(id);
      stop();
      const card = EventSubject.shape.card.safeParse(session.cardId);
      this.record({
        kind: "user.message",
        project: session.project ?? "",
        card: card.success ? card.data : null,
        actor: "user",
        data: { message: id, session: session.id },
      });
    });
    try {
      return await send();
    } finally {
      stop();
    }
  }

  /** Record every notification the Notifier tells the hub about, which it does right after storing it. */
  followNotifications(hub: Hub): void {
    hub.subscribe("*", (msg) => {
      if (msg.type !== "notification") return;
      // Published in the same synchronous step as its insert: the newest row is this notification.
      const row = this.d.db.get<{ id: string }>("SELECT id FROM notifications ORDER BY rowid DESC LIMIT 1");
      if (!row) return;
      const project = msg.url?.match(/^\/p\/([^/?#]+)/)?.[1] ?? "";
      this.record({
        kind: "notification.created",
        project,
        card: null,
        actor: "heart",
        data: { notification: row.id, event: msg.event, level: msg.level },
      });
    });
  }
}
