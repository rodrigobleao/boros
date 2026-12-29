import { countWithNoun, oneLine, type WorkSummary } from "@boros/application";
import { MAX_SUMMARY_CHARS, MINUTES_PER_HOUR, MS_PER_MINUTE } from "@boros/kernel";
import { withoutTerminalSequences } from "../history/history.ts";
import { costShown, durationShown, shortened } from "../shared/format.ts";

type SignalsOfSummary = Pick<WorkSummary, "signals" | "signalsLeftOut">;
type Signal = SignalsOfSummary["signals"][number];

const MS_PER_HOUR = MINUTES_PER_HOUR * MS_PER_MINUTE;
const HOUR_DIGITS = 1;
const SHORTEST_WAIT_IN_HOURS_MS = MS_PER_HOUR / 10;

const SUBJECT_OF_EACH_KIND: Readonly<Record<Signal["kind"], string>> = {
  waited_for_person: "waits for a person",
  parked_streams: "causes that parked streams",
  costly_session: "sessions that cost far more a minute than usual",
  refused_test_file: "test files that gates refused over",
};

export function cutVisibleTextToLine(text: string): string {
  return shortened(withoutTerminalSequences(oneLine(text)), MAX_SUMMARY_CHARS);
}

function describeHoursWaited(waitedMs: number): string {
  if (waitedMs < SHORTEST_WAIT_IN_HOURS_MS) return "less than 0.1 hours";
  return `${(waitedMs / MS_PER_HOUR).toFixed(HOUR_DIGITS)} hours`;
}

function listStreamsOfSignal({ count, named }: Signal["streams"]): string {
  const notNamed = count - named.length;
  return `(${named.join(", ")}${notNamed === 0 ? "" : ` and ${notNamed} more`})`;
}

function describeWhatSignalFound(signal: Signal): string {
  const streams = countWithNoun(signal.streams.count, "stream");
  switch (signal.kind) {
    case "waited_for_person":
      return `${describeHoursWaited(signal.waitedMs)} waited for a person, in ${streams}, parked as ${signal.reason}: ${cutVisibleTextToLine(signal.firstWords)}`;
    case "parked_streams": {
      const behind =
        signal.parkedBehind === 0
          ? ""
          : `, with ${countWithNoun(signal.parkedBehind, "other stream")} parked behind`;
      return `${streams} parked ${countWithNoun(signal.times, "time")} as ${signal.reason}${behind}: ${cutVisibleTextToLine(signal.firstWords)}`;
    }
    case "costly_session":
      return `${costShown(signal.costMicroUsd)} in ${durationShown(signal.durationMs)}, ${costShown(signal.microUsdPerMinute)} a minute where the usual is ${costShown(signal.usualMicroUsdPerMinute)}: a session that ended at ${new Date(signal.at).toISOString()}`;
    case "refused_test_file":
      return `${streams} refused by gates that named one test file: ${cutVisibleTextToLine(signal.path)}`;
  }
}

export function describeSignalAndItsStreams(signal: Signal): string {
  return `${describeWhatSignalFound(signal)}  ${listStreamsOfSignal(signal.streams)}`;
}

export function listLinesOfSignals({ signals, signalsLeftOut }: SignalsOfSummary): string[] {
  return [
    ...signals.map(describeSignalAndItsStreams),
    ...signalsLeftOut.map(
      ({ kind, count }) => `${count} more left out, of the ${SUBJECT_OF_EACH_KIND[kind]}`,
    ),
  ];
}
