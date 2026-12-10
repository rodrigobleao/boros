import type { Migration } from "./migrations/migration";

/**
 * Migrations up to this version shipped before the additive-migration rule (ADR 0061): they are never edited, so they
 * are not checked.
 */
export const LAST_UNCHECKED_MIGRATION = 20;

const DECISION_ID = /^D-\d+$/;

/** Statements that take something away from the schema an older release reads. */
const REMOVALS: Array<{ pattern: RegExp; what: string }> = [
  { pattern: /\bDROP\s+COLUMN\b/i, what: "drops a column" },
  { pattern: /\bRENAME\s+COLUMN\b/i, what: "renames a column" },
  { pattern: /\bALTER\s+TABLE\s+\S+\s+RENAME\s+TO\b/i, what: "renames a table" },
  { pattern: /\bDROP\s+TABLE\b/i, what: "drops a table" },
];

/** SQL without its comments, so a comment that mentions a removal does not count. */
function code(sql: string): string {
  return sql.replace(/--[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
}

/**
 * Why a migration breaks the additive rule (ADR 0061), or null when it keeps it: a migration that drops or renames a
 * table or column must carry the breaking mark with the user's decision id, and a breaking mark always needs one.
 */
export function additiveProblem(m: Migration): string | null {
  if (m.version <= LAST_UNCHECKED_MIGRATION) return null;
  const removal = REMOVALS.find((r) => r.pattern.test(code(m.sql)));
  const name = `migration ${m.version}`;
  if (m.breaking && !DECISION_ID.test(m.breaking.decision.trim()))
    return `${name} is marked breaking without the user's decision id (D-n): got "${m.breaking.decision}"`;
  if (removal && !m.breaking)
    return `${name} ${removal.what} without the breaking mark: migrations are additive so older releases still run on the database (ADR 0061). Add a column or table instead, or mark it breaking: { decision: "D-n" } with the user's decision`;
  return null;
}
