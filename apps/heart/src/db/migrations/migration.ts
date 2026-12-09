/**
 * One schema change, applied once in its own transaction (Db.migrate). Each lives in its own file,
 * `migrations/NNNN-what.ts`, whose number is its version.
 */
export interface Migration {
  version: number;
  sql: string;
}
