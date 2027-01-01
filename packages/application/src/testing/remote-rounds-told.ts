import { NO_USAGE } from "@boros/kernel";
import { stateOf } from "../log/history.ts";
import type { StoredEvent } from "../ports.ts";
import { reportOf } from "../reports/report.ts";
import { historyOfBodies, parked, planned } from "./stored.ts";

const ROUTE = { runtime: "fake", model: "the-writer" };
export const [SEALED, ON_TOP, SENT_LATER] = ["a", "b", "c"].map((digit) => digit.repeat(40));
const REFUSAL = { gate: "tests", detail: "1 test failed" };

export type Purpose = "step" | "change" | "integration" | "entry";
export type At = readonly [number, unknown];

export const awaited = (purpose: Purpose) => ({ type: "ChecksAwaited", purpose });
export const sent = (purpose: Purpose, round: string, commit = SEALED) => ({
  type: "ChecksSent",
  purpose,
  commit,
  round,
});
export const gatesPassed = (purpose: Purpose) => ({ type: "GatesPassed", purpose });
export const gatesFailed = (purpose: Purpose) => ({ type: "GatesFailed", purpose, ...REFUSAL });
export const askedAgain = (purpose: Purpose) => ({ type: "GatesAskedAgain", purpose, ...REFUSAL });
export const couldNotRun = (purpose: Purpose) => ({ type: "GatesCouldNotRun", purpose, ...REFUSAL });
export const retryOfWholeChange = {
  type: "StepRetryGranted",
  step: 0,
  attempt: 2,
  feedback: { kind: "change_refused", ...REFUSAL },
};
export const resumed = { type: "StreamResumed" };
export const cancelled = parked("It is not wanted.", "cancelled");

export const ranAt = (instant: number, attempt = 1): At[] => [
  [instant, { type: "RunStarted", step: 0, attempt, route: ROUTE }],
  [instant, { type: "RunSucceeded", step: 0, attempt, usage: NO_USAGE, summary: "It is there." }],
];
export const UP_TO_GATES_OF_STEP: readonly At[] = [[0, planned()], ...ranAt(0)];
export const SEALED_AT_ZERO: readonly At[] = [
  ...UP_TO_GATES_OF_STEP,
  [0, gatesPassed("step")],
  [0, { type: "StepSealed", step: 0, commit: SEALED }],
];
export const PUT_ON_TOP_AT_ZERO: readonly At[] = [
  ...SEALED_AT_ZERO,
  [0, { type: "ChangeAssessed", head: SEALED, tier: "T0", because: "It is T0.", files: 1, lines: 4 }],
  [0, { type: "StreamRebased", head: ON_TOP }],
];

export function streamOf(name: string, ...events: readonly At[]): StoredEvent[] {
  const history = historyOfBodies(name, events);
  if (stateOf(history).status === "inconsistent") throw new Error(`The log of ${name} cannot be read.`);
  return history;
}

export function leaveOutRoundsOfReport(history: readonly StoredEvent[]): unknown {
  const withoutRounds = (counts: object) => ({ ...counts, roundsOfRemoteChecks: undefined });
  const report = reportOf([history]);
  return {
    ...withoutRounds(report),
    byPolicyHash: report.byPolicyHash.map(withoutRounds),
    byBorosCommit: report.byBorosCommit.map(withoutRounds),
    byFirstPlanSize: report.byFirstPlanSize.map(withoutRounds),
  };
}
