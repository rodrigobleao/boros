/**
 * One schema change, applied once in its own transaction (Db.migrate). Each lives in its own file,
 * `migrations/NNNN-what.ts`, whose number is its version. A card takes the next number free on its branch; the heart
 * renumbers it at merge when another card took that number first (FIX-108, ADR 0057).
 */
export interface Migration {
  version: number;
  sql: string;
}
