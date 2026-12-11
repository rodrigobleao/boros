import type { Migration } from "./migration";

/**
 * Audit instead of approval (ADR 0026): notification levels, the undo log of head actions and the digest.
 */
export const migration: Migration = {
  version: 4,
  sql: `
    ALTER TABLE notifications RENAME COLUMN priority TO level;
    UPDATE notifications SET level = CASE level
      WHEN 'low' THEN 'passive' WHEN 'medium' THEN 'active' WHEN 'high' THEN 'time_sensitive' ELSE level END;

    CREATE TABLE undo_log (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      id TEXT NOT NULL UNIQUE,
      project TEXT NOT NULL,
      card_id TEXT NOT NULL,
      action TEXT NOT NULL,
      summary TEXT NOT NULL,
      undoable INTEGER NOT NULL,
      before_json TEXT,
      at TEXT NOT NULL,
      undone_at TEXT,
      undo_note TEXT
    );
    CREATE INDEX undo_log_project ON undo_log(project, undone_at);

    CREATE TABLE digest_items (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      project TEXT NOT NULL,
      kind TEXT NOT NULL,
      ref TEXT NOT NULL,
      card_id TEXT,
      title TEXT NOT NULL,
      detail TEXT NOT NULL,
      created_at TEXT NOT NULL,
      acknowledged_at TEXT,
      resolved INTEGER NOT NULL DEFAULT 0,
      UNIQUE (project, kind, ref)
    );
    CREATE INDEX digest_items_open ON digest_items(project, acknowledged_at);

    CREATE TABLE digests (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      project TEXT NOT NULL,
      day TEXT NOT NULL,
      sent_at TEXT NOT NULL,
      items INTEGER NOT NULL,
      opened_at TEXT
    );
    CREATE INDEX digests_project ON digests(project, day);

    CREATE TABLE digest_audits (
      project TEXT NOT NULL,
      day TEXT NOT NULL,
      decision TEXT NOT NULL,
      verdict TEXT NOT NULL,
      at TEXT NOT NULL
    );
    CREATE INDEX digest_audits_project ON digest_audits(project, day);
  `,
};
