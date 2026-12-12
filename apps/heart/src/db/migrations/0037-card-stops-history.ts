import type { Migration } from "./migration";

/**
 * The history of card stops and merges (HEART-163). `card_recovery` keeps only a card's last stop; `card_stops` gets
 * one row per stop, never updated except for its outcome: `resumed_at` once the card runs again, `ended` (done,
 * cancelled, or blocked again) and `ended_at` once known. `attempt` is the n-th stop of the card for that cause. `plan`
 * is retry or digest, with `due_at` for a retry and `plan_note` for a digest. `card_rebases` holds each rebase that
 * moved a card's branch and the files it conflicted on; `merge_outcomes` gains the conflicting files and the runs and
 * rebases each merged card needed, and is no longer pruned. Past `card.blocked` notifications are backfilled as stops
 * with cause `unrecorded`, marked `backfilled`. Additive only.
 */
export const migration: Migration = {
  version: 37,
  sql: `
    CREATE TABLE card_stops (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project TEXT NOT NULL,
      card_id TEXT NOT NULL,
      cause TEXT NOT NULL,
      reason TEXT NOT NULL,
      attempt INTEGER NOT NULL,
      heart_version TEXT,
      stopped_at TEXT NOT NULL,
      plan TEXT NOT NULL,
      due_at TEXT,
      plan_note TEXT,
      resumed_at TEXT,
      ended TEXT,
      ended_at TEXT,
      backfilled INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX card_stops_card ON card_stops(project, card_id, id);

    CREATE TABLE card_rebases (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project TEXT NOT NULL,
      card_id TEXT NOT NULL,
      at TEXT NOT NULL,
      conflicts TEXT NOT NULL DEFAULT '[]'
    );
    CREATE INDEX card_rebases_card ON card_rebases(project, card_id);

    ALTER TABLE merge_outcomes ADD COLUMN conflict_files TEXT NOT NULL DEFAULT '[]';
    ALTER TABLE merge_outcomes ADD COLUMN runs INTEGER;
    ALTER TABLE merge_outcomes ADD COLUMN rebases INTEGER;

    INSERT INTO card_stops (project, card_id, cause, reason, attempt, heart_version, stopped_at, plan, backfilled)
      SELECT substr(url, 4), substr(title, 1, length(title) - 8), 'unrecorded', body, 0, NULL, at, 'unknown', 1
      FROM notifications
      WHERE event = 'card.blocked' AND url LIKE '/p/_%' AND instr(substr(url, 4), '/') = 0
        AND title LIKE '_% blocked'
      ORDER BY at;
  `,
};
