/** Decision records (BRAIN-6): an accepted one is never edited, only superseded by a new one. */

export function isAdr(path: string): boolean {
  return /(^|\/)(adr|adrs|decisions)\/[^/]+\.md$/i.test(path);
}

/** Why an agent never gets an accepted ADR in its write scope. */
export const FROZEN_ADR = "an accepted ADR is never edited: write a new ADR that supersedes it";

/**
 * Whether a decision record's status closes it: accepted, or already superseded or deprecated. A proposed one, a
 * template or a file without a status is not.
 */
export function isFrozenAdr(content: string): boolean {
  const status =
    /^[-*\s]*\**status\**\s*:\**\s*(.+)$/im.exec(content)?.[1] ??
    /^#+\s*status\s*\n+\s*(.+)$/im.exec(content)?.[1];
  return /^\**(accepted|superseded|deprecated)\b/i.test(status?.trim() ?? "");
}
