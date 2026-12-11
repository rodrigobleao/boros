import type { Migration } from "./migration";

/**
 * Review findings tracked across rounds (HEART-103): each blocking finding a card's review raised on a pull request,
 * numbered within it, with its state (`open`, `resolved`, `disputed`) and the rounds that opened and last changed it.
 * Additive only.
 */
export const migration: Migration = {
  version: 30,
  sql: `
    CREATE TABLE review_findings (
      project TEXT NOT NULL,
      card TEXT NOT NULL,
      pr INTEGER NOT NULL,
      id INTEGER NOT NULL,
      state TEXT NOT NULL,
      file TEXT,
      line TEXT,
      summary TEXT NOT NULL,
      rule TEXT,
      evidence TEXT,
      why TEXT,
      opened_round INTEGER NOT NULL,
      updated_round INTEGER NOT NULL,
      PRIMARY KEY (project, card, pr, id)
    );
  `,
};
