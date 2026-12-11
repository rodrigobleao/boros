import type { Migration } from "./migration";

/**
 * The supervision ladder's steps (HEART-107): each step taken on an agent attempt (nudge, kill-and-resume,
 * resume-with-wrap-up, escalate) with the state that triggered it and why, so the ladder decides from the attempt's
 * own history and a restarted heart keeps its wrap-ups and escalations. Additive only.
 */
export const migration: Migration = {
  version: 27,
  sql: `
    CREATE TABLE supervision_steps (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      attempt TEXT NOT NULL,
      step TEXT NOT NULL,
      state TEXT NOT NULL,
      reason TEXT NOT NULL,
      at TEXT NOT NULL
    );
    CREATE INDEX supervision_steps_attempt ON supervision_steps(attempt, id);
  `,
};
