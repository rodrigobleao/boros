import type { Migration } from "./migration";

/**
 * The event log (HEART-97, ADR 0072): `events` is append-only, with `seq` never reused, and `event_consumers` holds
 * how far each named consumer has read. The triggers refuse any change to an event and the removal of a card's events;
 * only system events (no card) are removed, once past their retention. Additive only.
 */
export const migration: Migration = {
  version: 32,
  sql: `
    CREATE TABLE events (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      at TEXT NOT NULL,
      project TEXT NOT NULL,
      card TEXT,
      kind TEXT NOT NULL,
      actor TEXT NOT NULL,
      data TEXT NOT NULL CHECK (json_valid(data))
    );
    CREATE INDEX events_card ON events(project, card, seq) WHERE card IS NOT NULL;
    CREATE INDEX events_system_age ON events(at) WHERE card IS NULL;
    CREATE TABLE event_consumers (
      name TEXT PRIMARY KEY,
      seq INTEGER NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TRIGGER events_never_updated BEFORE UPDATE ON events
    BEGIN
      SELECT RAISE(ABORT, 'events are append-only');
    END;
    CREATE TRIGGER events_card_kept BEFORE DELETE ON events WHEN OLD.card IS NOT NULL
    BEGIN
      SELECT RAISE(ABORT, 'card events are kept with the card');
    END;
  `,
};
