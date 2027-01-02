import { MS_PER_DAY } from "@boros/kernel";
import type { StoredEvent } from "../ports.ts";
import type { Reading } from "../readings/reading.ts";
import type { Days, Signal } from "../readings/signal.ts";
import { areSignalsOfOneCause } from "../reports/signals-of-parks.ts";

export const DAYS_A_CAUSE_STAYS_KNOWN = 7;

type Histories = readonly (readonly StoredEvent[])[];

export type SignalsToRead = { readonly unread: readonly Signal[]; readonly known: number };

function listSignalsExplainedLately(readings: readonly Reading[], { until }: Days): Signal[] {
  return readings
    .filter((reading) => reading.until >= until - DAYS_A_CAUSE_STAYS_KNOWN * MS_PER_DAY)
    .flatMap((reading) => (reading.kind === "read" ? reading.findings : []))
    .flatMap(({ signals }) => signals);
}

function isCauseUnknown(signal: Signal, explained: readonly Signal[], histories: Histories): boolean {
  switch (signal.kind) {
    case "costly_session":
      return true;
    case "refused_test_file":
      return !explained.some((one) => one.kind === "refused_test_file" && one.path === signal.path);
    case "waited_for_person":
    case "parked_streams":
      return !explained.some((one) => "reason" in one && areSignalsOfOneCause(histories, signal, one));
  }
}

export function leaveOutKnownSignals(
  signals: readonly Signal[],
  readings: readonly Reading[],
  days: Days,
  histories: Histories,
): SignalsToRead {
  const explained = listSignalsExplainedLately(readings, days);
  const unread = signals.filter((signal) => isCauseUnknown(signal, explained, histories));
  return { unread, known: signals.length - unread.length };
}
