/**
 * One schema change, applied once in its own transaction (Db.migrate). Each lives in its own file,
 * `migrations/NNNN-what.ts`, whose number is its version. A card takes the next number free on its branch; the heart
 * renumbers it at merge when another card took that number first (FIX-108, ADR 0057).
 */
export interface Migration {
  version: number;
  sql: string;
  /**
   * Migrations are additive (ADR 0060): they add tables, columns and indexes, so an older release still runs on the
   * newer database and a rollback works. A migration that drops or renames a table or column is breaking: it needs the
   * user's decision (`D-n`). Before it runs the heart backs up state.db, and no rollback goes to a release older than
   * it (the schema floor).
   */
  breaking?: { decision: string };
}
