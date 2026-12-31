import type { GateFailure, ParkReason } from "@boros/kernel";
import { leaveOutEventsBesideWork } from "../log/events-left-out.ts";
import type { StoredEvent } from "../ports.ts";

const PARKED_FOR_A_FAILURE: ReadonlySet<ParkReason> = new Set(["attempts_exhausted", "broken_after_rebase"]);

const EVENTS_THAT_TRY_NOTHING: ReadonlySet<StoredEvent["body"]["type"]> = new Set([
  "StreamStopping",
  "WorkStopped",
  "StreamParked",
  "StreamResumed",
  "DiagnosisStarted",
  "StepDiagnosed",
  "DiagnosisFailed",
  "DiagnosisPostponed",
  "ReplanningStarted",
  "ReplanningFailed",
  "ReplanningPostponed",
  "AnalystAskedAtLadderEnd",
  "AnalystFailed",
  "AnalystPostponed",
  "AnalystSaidGoOnAtLadderEnd",
  "AnalystSaidReplan",
  "AnalystSaidStopAtLadderEnd",
  "RequestCalledInvalid",
  "StreamGivingPlace",
  "PlaceGiven",
  "PlaceTakenAgain",
]);

export function gateRefusalBehindPark(history: readonly StoredEvent[]): GateFailure | undefined {
  const told = leaveOutEventsBesideWork(history);
  const park = told.at(-1)?.body;
  if (park?.type !== "StreamParked" || !PARKED_FOR_A_FAILURE.has(park.reason)) return undefined;
  const failure = told.findLast(({ body }) => !EVENTS_THAT_TRY_NOTHING.has(body.type))?.body;
  return failure?.type === "GatesFailed" ? { gate: failure.gate, detail: failure.detail } : undefined;
}
