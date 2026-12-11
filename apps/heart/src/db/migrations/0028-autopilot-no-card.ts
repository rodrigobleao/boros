import type { Migration } from "./migration";

/**
 * The autopilot's escalation ladder (FIX-61, ADR 0069): one row per blocked card and situation, with the last step it
 * climbed (rewrite, split, cancel or ask), when, and the recorded reason; and the blocked cards it has seen, since
 * when. Cards already blocked when this migration runs are seen "long ago", so they climb on the first tick after the
 * update. Additive only.
 */
export const migration: Migration = {
  version: 28,
  sql: `
    CREATE TABLE autopilot_ladder (
      project TEXT NOT NULL,
      card_id TEXT NOT NULL,
      situation TEXT NOT NULL,
      step TEXT NOT NULL,
      climbed_at TEXT NOT NULL,
      reason TEXT NOT NULL,
      PRIMARY KEY (project, card_id, situation)
    );
    CREATE TABLE autopilot_seen (
      project TEXT NOT NULL,
      card_id TEXT NOT NULL,
      seen_at TEXT NOT NULL,
      PRIMARY KEY (project, card_id)
    );
    INSERT INTO autopilot_seen (project, card_id, seen_at)
      SELECT project, id, '1970-01-01T00:00:00.000Z' FROM cards WHERE status = 'blocked';
  `,
};
