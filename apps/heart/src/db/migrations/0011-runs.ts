import type { Migration } from "./migration";

/**
 * Each eat and lick all, and its summary frozen when it ends (UI-35). `cards`: the cards a lick all queued;
 * `failures`: its interviews that failed (JSON arrays). `summary` is null until the run ends.
 */
export const migration: Migration = {
  version: 11,
  sql: `
    CREATE TABLE run_summaries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project TEXT NOT NULL,
      kind TEXT NOT NULL,
      started_at TEXT NOT NULL,
      ended_at TEXT,
      cards TEXT NOT NULL DEFAULT '[]',
      failures TEXT NOT NULL DEFAULT '[]',
      summary TEXT,
      seen_at TEXT
    );
    CREATE INDEX run_summaries_open ON run_summaries(project, kind, ended_at);
  `,
};
