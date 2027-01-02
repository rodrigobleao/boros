import { NO_USAGE, type RunUsage } from "@boros/kernel";

export type SessionCounts = {
  readonly totals: RunUsage;
  readonly olderTotals?: RunUsage;
};

export type SessionRef = SessionCounts & { readonly id: string };

export const NOTHING_CONSUMED: SessionCounts = { totals: NO_USAGE };

const SEPARATOR = "~";

const WHOLE_NUMBER = /^\d+$/;

export const FIELDS_IN_REFERENCE_ORDER = [
  "inputTokens",
  "cacheWriteTokens",
  "cacheReadTokens",
  "outputTokens",
  "costMicroUsd",
] as const;

export function writeSessionRef({ id, totals, olderTotals }: SessionRef): string {
  const groups = olderTotals === undefined ? [totals] : [totals, olderTotals];
  const numbers = groups.flatMap((group) => FIELDS_IN_REFERENCE_ORDER.map((field) => group[field]));
  return [id, ...numbers].join(SEPARATOR);
}

export function nameSessionWithCounts(
  id: string | undefined,
  counts: SessionCounts,
): { readonly session?: string } {
  return id === undefined ? {} : { session: writeSessionRef({ ...counts, id }) };
}

function readTotalsOfGroup(group: readonly string[]): RunUsage | undefined {
  const isWellFormed =
    group.length === FIELDS_IN_REFERENCE_ORDER.length && group.every((part) => WHOLE_NUMBER.test(part));
  if (!isWellFormed) return undefined;
  const totals = Object.fromEntries(
    FIELDS_IN_REFERENCE_ORDER.map((field, index) => [field, Number(group[index])]),
  );
  return { ...NO_USAGE, ...totals };
}

/** Reads a reference. One that boros did not write is taken as a session id with nothing consumed. */
export function readSessionRef(written: string): SessionRef {
  const [id = written, ...parts] = written.split(SEPARATOR);
  const totals = readTotalsOfGroup(parts.slice(0, FIELDS_IN_REFERENCE_ORDER.length));
  const olderParts = parts.slice(FIELDS_IN_REFERENCE_ORDER.length);
  if (totals !== undefined && olderParts.length === 0) return { id, totals };
  const olderTotals = readTotalsOfGroup(olderParts);
  if (totals === undefined || olderTotals === undefined) return { id, totals: NO_USAGE };
  return { id, totals, olderTotals };
}
