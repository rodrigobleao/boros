import { type AuditedAction, Card, UndoEntry } from "@boros/shared";
import type { Db } from "../db/database";

interface Row {
  id: string;
  project: string;
  card_id: string;
  action: string;
  summary: string;
  undoable: number;
  before_json: string | null;
  at: string;
  undone_at: string | null;
  undo_note: string | null;
}

/** An entry with the card as it was before the action (null when the action created it). */
export interface UndoRecord {
  entry: UndoEntry;
  before: Card | null;
}

/**
 * The persisted undo log (ADR 0026): every card action a head ran without waiting for the user, with the card as
 * it was before, so the user can audit it in the digest and take it back.
 */
export class UndoLog {
  constructor(
    private readonly db: Db,
    private readonly now: () => Date = () => new Date(),
  ) {}

  record(input: {
    project: string;
    card: string;
    action: AuditedAction;
    summary: string;
    before: Card | null;
  }): UndoEntry {
    return this.db.tx(() => {
      const n = this.db.get<{ n: number }>("SELECT COALESCE(MAX(seq), 0) + 1 AS n FROM undo_log")?.n ?? 1;
      const id = `U-${n}`;
      this.db.run(
        "INSERT INTO undo_log (id, project, card_id, action, summary, undoable, before_json, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        id,
        input.project,
        input.card,
        input.action,
        input.summary,
        input.action === "reply_fang" ? 0 : 1,
        input.before ? JSON.stringify(input.before) : null,
        this.now().toISOString(),
      );
      return this.entryOf(this.row(id) as Row);
    });
  }

  get(id: string): UndoRecord | null {
    const row = this.row(id);
    if (!row) return null;
    return {
      entry: this.entryOf(row),
      before: row.before_json ? Card.parse(JSON.parse(row.before_json)) : null,
    };
  }

  /** A project's entries, oldest first; only those not undone yet when `open`. */
  list(project: string, open = false): UndoEntry[] {
    return this.db
      .all<Row>(
        `SELECT * FROM undo_log WHERE project = ?${open ? " AND undone_at IS NULL" : ""} ORDER BY seq`,
        project,
      )
      .map((r) => this.entryOf(r));
  }

  markUndone(id: string, note: string): UndoEntry {
    this.db.run(
      "UPDATE undo_log SET undone_at = ?, undo_note = ? WHERE id = ?",
      this.now().toISOString(),
      note,
      id,
    );
    const row = this.row(id);
    if (!row) throw new Error(`no undo entry ${id}`);
    return this.entryOf(row);
  }

  private row(id: string): Row | undefined {
    return this.db.get<Row>("SELECT * FROM undo_log WHERE id = ?", id);
  }

  private entryOf(r: Row): UndoEntry {
    return UndoEntry.parse({
      id: r.id,
      project: r.project,
      card: r.card_id,
      action: r.action,
      summary: r.summary,
      undoable: r.undoable === 1,
      at: r.at,
      undoneAt: r.undone_at,
      undoNote: r.undo_note,
    });
  }
}
