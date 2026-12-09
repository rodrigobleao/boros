import type { Migration } from "./migration";

/**
 * Project lessons waiting for the next lessons pull request (FIX-64). `key` is the normalised text, so a lesson
 * waits only once per repository; `rejections` counts the pull requests with it that were refused.
 */
export const migration: Migration = {
  version: 13,
  sql: `
    CREATE TABLE lessons (
      project TEXT NOT NULL,
      repo TEXT NOT NULL,
      key TEXT NOT NULL,
      text TEXT NOT NULL,
      card_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      rejections INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (project, repo, key)
    );
  `,
};
