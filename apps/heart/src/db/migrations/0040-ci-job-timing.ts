import type { Migration } from "./migration";

/**
 * When each CI job started and finished (HEART-185), as GitHub reports them on the check run: a job's duration is
 * their difference, and the median of its successful runs is read through an index. Runs recorded before have null.
 * Additive.
 */
export const migration: Migration = {
  version: 40,
  sql: `
    ALTER TABLE ci_runs ADD COLUMN started_at TEXT;
    ALTER TABLE ci_runs ADD COLUMN completed_at TEXT;
    CREATE INDEX ci_runs_job_duration ON ci_runs(project, repo, job, conclusion, recorded_at);
  `,
};
