import type { Migration } from "./migration";

/**
 * Self-healing CI (HEART-29): every check run of a card's pull request, with its commit, conclusion and the failed
 * tests read from its log; and the jobs and tests found flaky (failed, then passed on the same commit).
 */
export const migration: Migration = {
  version: 20,
  sql: `
    CREATE TABLE ci_runs (
      project TEXT NOT NULL,
      repo TEXT NOT NULL,
      run_id INTEGER NOT NULL,
      card_id TEXT NOT NULL,
      branch TEXT NOT NULL,
      sha TEXT NOT NULL,
      job TEXT NOT NULL,
      conclusion TEXT NOT NULL,
      failed_tests TEXT NOT NULL,
      recorded_at TEXT NOT NULL,
      PRIMARY KEY (project, repo, run_id)
    );
    CREATE INDEX ci_runs_card ON ci_runs(project, card_id);
    CREATE INDEX ci_runs_job ON ci_runs(project, repo, job, sha);
    CREATE TABLE ci_flaky (
      project TEXT NOT NULL,
      repo TEXT NOT NULL,
      kind TEXT NOT NULL,
      name TEXT NOT NULL,
      sha TEXT NOT NULL,
      marked_at TEXT NOT NULL,
      PRIMARY KEY (project, repo, kind, name)
    );
  `,
};
