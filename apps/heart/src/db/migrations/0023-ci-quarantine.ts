import type { Migration } from "./migration";

/**
 * Quarantined flaky tests (FIX-139): a test that failed and then passed on the same commit is quarantined until
 * `expires_at`, with one owner FIX card that makes it deterministic. While quarantined, a CI failure of only such tests
 * re-runs once and never blocks a card. `entries` counts how many times it entered quarantine, `failures` the flaky
 * failures seen (each appended to the owner card). Additive only.
 */
export const migration: Migration = {
  version: 23,
  sql: `
    CREATE TABLE ci_quarantine (
      project TEXT NOT NULL,
      repo TEXT NOT NULL,
      test TEXT NOT NULL,
      owner_card TEXT,
      since TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      entries INTEGER NOT NULL DEFAULT 1,
      failures INTEGER NOT NULL DEFAULT 1,
      PRIMARY KEY (project, repo, test)
    );
    CREATE INDEX ci_quarantine_expiry ON ci_quarantine(project, expires_at);
  `,
};
