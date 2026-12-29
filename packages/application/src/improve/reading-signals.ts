import { MS_PER_DAY } from "@boros/kernel";
import type { StoredEvent } from "../ports.ts";
import type { Reading } from "../reports/reading.ts";
import type { Days, Signal } from "../reports/signal.ts";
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

function isOnCauseOf(signal: Signal, explained: Signal, histories: Histories): boolean {
  switch (signal.kind) {
    case "costly_session":
      return false;
    case "refused_test_file":
      return explained.kind === "refused_test_file" && explained.path === signal.path;
    case "waited_for_person":
    case "parked_streams":
      return "reason" in explained && areSignalsOfOneCause(histories, signal, explained);
  }
}

export function leaveOutKnownSignals(
  signals: readonly Signal[],
  readings: readonly Reading[],
  days: Days,
  histories: Histories,
): SignalsToRead {
  const explained = listSignalsExplainedLately(readings, days);
  const unread = signals.filter((signal) => !explained.some((one) => isOnCauseOf(signal, one, histories)));
  return { unread, known: signals.length - unread.length };
}
