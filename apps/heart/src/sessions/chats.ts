import {
  type ChatTitleSource,
  DEFAULT_CHAT_TITLE,
  displayCardRef,
  type HeadChatInfo,
  type HeadChatKind,
} from "@boros/shared";
import type { Db } from "../db/database";

interface ChatRow {
  session_id: string;
  project: string;
  kind: HeadChatKind;
  card_id: string | null;
  title_source: ChatTitleSource;
  archived_at: string | null;
  created_at: string;
}

export interface ChatEntry {
  sessionId: string;
  project: string;
  info: HeadChatInfo;
  createdAt: string;
}

const MAX_TITLE = 60;

/** A chat's first message as its title: one line, shortened. */
export function titleFromMessage(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  if (line.length === 0) return DEFAULT_CHAT_TITLE;
  return line.length > MAX_TITLE ? `${line.slice(0, MAX_TITLE - 1).trimEnd()}…` : line;
}

/** The title of a card's chat: "<ID> · <card title>", the id as `#12` in a single-repo project (boros#848). */
export function cardChatTitle(card: { id: string; title: string }, singleRepo = false): string {
  return `${displayCardRef(card.id, singleRepo)} · ${card.title}`;
}

/**
 * The project's head chats (ADR 0027): which sessions are chats, of what kind, and whether they are still open. The
 * global head is a single chat and is not listed here.
 */
export class ChatStore {
  constructor(
    private readonly db: Db,
    private readonly now: () => string,
  ) {}

  register(sessionId: string, project: string, kind: HeadChatKind, cardId: string | null): void {
    this.db.run(
      `INSERT INTO head_chats (session_id, project, kind, card_id, title_source, created_at)
       VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(session_id) DO NOTHING`,
      sessionId,
      project,
      kind,
      cardId,
      kind === "card" ? "card" : "default",
      this.now(),
    );
  }

  get(sessionId: string): ChatEntry | undefined {
    const row = this.db.get<ChatRow>("SELECT * FROM head_chats WHERE session_id = ?", sessionId);
    return row && toEntry(row);
  }

  /** The chats still in the sidebar, oldest first. */
  open(project: string): ChatEntry[] {
    return this.db
      .all<ChatRow>(
        "SELECT * FROM head_chats WHERE project = ? AND archived_at IS NULL ORDER BY created_at, rowid",
        project,
      )
      .map(toEntry);
  }

  /** The project's current Boros Head: where project-wide events go. */
  currentBoros(project: string): ChatEntry | undefined {
    return this.open(project)
      .filter((c) => c.info.kind === "boros")
      .at(-1);
  }

  /** The open chat about a card, if any. */
  forCard(project: string, cardId: string): ChatEntry | undefined {
    return this.open(project).find((c) => c.info.kind === "card" && c.info.cardId === cardId);
  }

  /** The latest chat about a card, open or archived: the card's details link to it. */
  latestForCard(project: string, cardId: string): ChatEntry | undefined {
    const row = this.db.get<ChatRow>(
      "SELECT * FROM head_chats WHERE project = ? AND kind = 'card' AND card_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1",
      project,
      cardId,
    );
    return row && toEntry(row);
  }

  archive(sessionId: string): boolean {
    const entry = this.get(sessionId);
    if (!entry || entry.info.archivedAt) return false;
    this.db.run("UPDATE head_chats SET archived_at = ? WHERE session_id = ?", this.now(), sessionId);
    return true;
  }

  setTitleSource(sessionId: string, source: ChatTitleSource): void {
    this.db.run("UPDATE head_chats SET title_source = ? WHERE session_id = ?", source, sessionId);
  }
}

function toEntry(r: ChatRow): ChatEntry {
  return {
    sessionId: r.session_id,
    project: r.project,
    createdAt: r.created_at,
    info: { kind: r.kind, cardId: r.card_id, titleSource: r.title_source, archivedAt: r.archived_at },
  };
}
