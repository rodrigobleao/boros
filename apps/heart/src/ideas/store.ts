import { Idea, type IdeaStatus } from "@boros/shared";
import type { Db } from "../db/database";

interface Row {
  id: string;
  project: string;
  text: string;
  status: string;
  session_id: string | null;
  created_at: string;
}

const toIdea = (r: Row): Idea =>
  Idea.parse({
    id: r.id,
    project: r.project,
    text: r.text,
    status: r.status,
    sessionId: r.session_id,
    createdAt: r.created_at,
  });

/** The project's ideas (ADR 0100), in the heart's database. An idea is never a card and starts no session. */
export class IdeaStore {
  constructor(
    private readonly db: Db,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** Stores the idea; the same id again returns the stored one and changes nothing. */
  create(project: string, id: string, text: string): Idea {
    return this.db.tx(() => {
      this.db.run(
        "INSERT OR IGNORE INTO ideas (id, project, text, status, created_at) VALUES (?, ?, ?, 'open', ?)",
        id,
        project,
        text,
        this.now().toISOString(),
      );
      const row = this.db.get<Row>("SELECT * FROM ideas WHERE id = ?", id);
      if (!row) throw new Error("the idea was not stored");
      return toIdea(row);
    });
  }

  get(id: string): Idea | undefined {
    const row = this.db.get<Row>("SELECT * FROM ideas WHERE id = ?", id);
    return row ? toIdea(row) : undefined;
  }

  /** Open ideas of a project, newest first. */
  open(project: string): Idea[] {
    return this.db
      .all<Row>(
        "SELECT * FROM ideas WHERE project = ? AND status = 'open' ORDER BY created_at DESC, rowid DESC",
        project,
      )
      .map(toIdea);
  }

  /**
   * Removes an idea; false when it was not there. Its id stays, without the text, so a capture the device sends
   * again after the delete (its first answer was lost) is not stored a second time.
   */
  delete(project: string, id: string): boolean {
    const idea = this.get(id);
    if (!idea || idea.project !== project || idea.status === "deleted") return false;
    this.db.run(
      "UPDATE ideas SET status = ?, text = '', session_id = NULL WHERE id = ?",
      "deleted" satisfies IdeaStatus,
      id,
    );
    return true;
  }

  /** Marks an open idea as interviewed by a chat; false when it was not open. */
  interview(project: string, id: string, sessionId: string): boolean {
    const idea = this.get(id);
    if (!idea || idea.project !== project || idea.status !== "open") return false;
    this.db.run(
      "UPDATE ideas SET status = ?, session_id = ? WHERE id = ?",
      "interviewed" satisfies IdeaStatus,
      sessionId,
      id,
    );
    return true;
  }

  /** Puts an idea back on the column when the chat that interviewed it never got its text; false otherwise. */
  reopen(id: string, sessionId: string): boolean {
    const idea = this.get(id);
    if (idea?.status !== "interviewed" || idea.sessionId !== sessionId) return false;
    this.db.run(
      "UPDATE ideas SET status = ?, session_id = NULL WHERE id = ?",
      "open" satisfies IdeaStatus,
      id,
    );
    return true;
  }
}
