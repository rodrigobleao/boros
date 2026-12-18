import type { Migration } from "./migration";

/**
 * The board SLO lookup (`slo/sources.ts`) reads a project's `board.listed` events by the project in their data: a
 * partial expression index keeps it from scanning the whole event log. Additive (ADR 0061).
 */
export const migration: Migration = {
  version: 43,
  sql: `
    CREATE INDEX IF NOT EXISTS events_board_listed
      ON events(json_extract(data, '$.project'), at)
      WHERE card IS NULL AND kind = 'board.listed';
  `,
};
