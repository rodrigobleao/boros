import type { Migration } from "./migration";

/**
 * The head's triage of blocked cards (boros#1278): one row per blocked occurrence (the `card.status_changed` event
 * that blocked the card, by its `seq`), holding what triage decided for it and how far it got. The row is the durable
 * claim that keeps a replayed event, or a heart restarted between deciding and acting, from acting twice. Additive.
 */
export const migration: Migration = {
  version: 42,
  sql: `
    CREATE TABLE IF NOT EXISTS blocked_triage (
      event_seq INTEGER PRIMARY KEY,
      project TEXT NOT NULL,
      card_id TEXT NOT NULL,
      cause TEXT,
      stop_id INTEGER,
      action TEXT NOT NULL,
      reason TEXT NOT NULL,
      brief TEXT,
      step TEXT NOT NULL,
      outcome TEXT,
      decided_at TEXT NOT NULL,
      done_at TEXT
    );
    CREATE INDEX IF NOT EXISTS blocked_triage_card ON blocked_triage(project, card_id);
  `,
};
