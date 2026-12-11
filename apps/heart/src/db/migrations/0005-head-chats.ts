import type { Migration } from "./migration";

/**
 * Several head chats per project (ADR 0027): which sessions are chats, of what kind, and whether still open.
 */
export const migration: Migration = {
  version: 5,
  sql: `
    CREATE TABLE head_chats (
      session_id TEXT PRIMARY KEY,
      project TEXT NOT NULL,
      kind TEXT NOT NULL,
      card_id TEXT,
      title_source TEXT NOT NULL DEFAULT 'default',
      archived_at TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX head_chats_project ON head_chats(project, archived_at);
    INSERT INTO head_chats (session_id, project, kind, card_id, title_source, archived_at, created_at)
      SELECT s.id, s.project, 'boros', NULL, 'default', NULL, s.started_at FROM sessions s
      WHERE s.kind = 'head' AND s.project IS NOT NULL
        AND s.started_at = (SELECT MAX(x.started_at) FROM sessions x WHERE x.kind = 'head' AND x.project = s.project);
  `,
};
