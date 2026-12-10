import type { Migration } from "./migration";

/**
 * The catalog became "prey" (ADR 0018): its table and its project's slug follow.
 */
export const migration: Migration = {
  version: 2,
  sql: `
    ALTER TABLE catalog_usage RENAME TO prey_usage;
    UPDATE prey_usage SET project = 'boros-prey' WHERE project = 'boros-catalog';
    UPDATE sessions SET project = 'boros-prey' WHERE project = 'boros-catalog';
    UPDATE cards SET project = 'boros-prey' WHERE project = 'boros-catalog';
    UPDATE runs SET project = 'boros-prey' WHERE project = 'boros-catalog';
    UPDATE leases SET project = 'boros-prey' WHERE project = 'boros-catalog';
    UPDATE eats SET project = 'boros-prey' WHERE project = 'boros-catalog';
    UPDATE merge_queue SET project = 'boros-prey' WHERE project = 'boros-catalog';
  `,
};
