import { StreamIdSchema } from "../shared/ids.ts";
import type { DefectsTaken, SecondReadingOutcome, StreamCommand } from "../work/commands.ts";
import type { RunUsage } from "../work/run.ts";
import { isWaitingForDefectsReport, isWaitingForSecondReading, type StreamState } from "../work/state.ts";
import { FINDING } from "./walk-examples.ts";

const DEFECTS_TAKEN: readonly DefectsTaken[] = [
  { kind: "issue", place: { address: "https://forge.test/shop/issues/9", number: 9 } },
  { kind: "request", stream: StreamIdSchema.parse("mending") },
  { kind: "nowhere" },
];

function reportsOfDefectsTaken(ask: number): StreamCommand[] {
  return DEFECTS_TAKEN.map((outcome) => ({ type: "ReportDefectsTaken", ask, outcome }));
}

function reportsOfSecondReading(
  ask: number,
  usage: RunUsage,
  postponed: SecondReadingOutcome,
): StreamCommand[] {
  const read = { type: "ReportSecondReading", ask, usage } as const;
  return [
    { ...read, outcome: { kind: "no_defect_found" } },
    { ...read, outcome: { kind: "defects_found", findings: [FINDING] } },
    { ...read, outcome: { kind: "no_verdict", why: "the reader gave no verdict" } },
    { ...read, outcome: postponed },
  ];
}

export function answersAfterMerge(
  state: StreamState,
  ask: number,
  usage: RunUsage,
  postponed: SecondReadingOutcome,
): StreamCommand[] {
  if (isWaitingForDefectsReport(state)) return reportsOfDefectsTaken(ask);
  return isWaitingForSecondReading(state) ? reportsOfSecondReading(ask, usage, postponed) : [];
}

export function reportsOutOfPlaceAfterMerge(ask: number, usage: RunUsage): StreamCommand[] {
  return [
    { type: "ReportSecondReading", ask, outcome: { kind: "no_defect_found" }, usage },
    { type: "ReportDefectsTaken", ask, outcome: { kind: "nowhere" } },
  ];
}
