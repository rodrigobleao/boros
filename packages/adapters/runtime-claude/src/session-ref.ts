import { NO_USAGE, type RunUsage } from "@boros/kernel";

/**
 * The name boros keeps for a session of Claude Code: its id, and what the session had consumed when
 * the run ended. Claude Code reports the totals of a session, earlier runs included. A run that
 * picks the session up takes those totals from here, and counts only what came after.
 */
export type SessionRef = {
  readonly id: string;
  readonly totals: RunUsage;
};

const SEPARATOR = "~";

/** The parts of a reference after the id, in this order. */
const FIELDS = [
  "inputTokens",
  "cacheWriteTokens",
  "cacheReadTokens",
  "outputTokens",
  "costMicroUsd",
] as const;

export function writeSessionRef(ref: SessionRef): string {
  return [ref.id, ...FIELDS.map((field) => ref.totals[field])].join(SEPARATOR);
}

/** Reads a reference. One that boros did not write is taken as a session id with nothing consumed. */
export function readSessionRef(written: string): SessionRef {
  const [id = written, ...numbers] = written.split(SEPARATOR);
  const values = numbers.map(Number);
  const wellFormed =
    values.length === FIELDS.length && values.every((value) => Number.isInteger(value) && value >= 0);
  if (!wellFormed) return { id, totals: NO_USAGE };
  const totals = Object.fromEntries(FIELDS.map((field, index) => [field, values[index] ?? 0]));
  return { id, totals: { ...NO_USAGE, ...totals } };
}
