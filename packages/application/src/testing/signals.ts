import { InstantSchema, MS_PER_DAY } from "@boros/kernel";
import type { StoredEvent } from "../ports.ts";
import type { Signal } from "../readings/signal.ts";
import { summaryOf, type WorkSummary } from "../reports/summary.ts";
import { stored } from "./stored.ts";

export const SINCE = 10 * MS_PER_DAY;
export const UNTIL = 11 * MS_PER_DAY;

type Told = readonly [occurredAt: number, body: unknown, by?: "boros"];

export function historyToldBy(stream: string, told: readonly Told[]): StoredEvent[] {
  return told.map(([occurredAt, body, by], index) =>
    stored(stream, index + 1, occurredAt, body, by === "boros"),
  );
}

export function summaryOfTestDays(histories: readonly (readonly StoredEvent[])[]): WorkSummary {
  return summaryOf(histories, InstantSchema.parse(SINCE), InstantSchema.parse(UNTIL));
}

export function signalsOfKind(
  kind: Signal["kind"],
  histories: readonly (readonly StoredEvent[])[],
): Signal[] {
  return summaryOfTestDays(histories).signals.filter((signal) => signal.kind === kind);
}
