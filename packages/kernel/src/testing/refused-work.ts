import type { Policy } from "../policy/policy.ts";
import type { RefusedRound } from "../state/refused-round.ts";
import type { StreamState } from "../state/state.ts";
import { TEST_POLICY } from "./arbitraries.ts";
import { planned, ran, refusedAtOnceBy, start, told } from "./telling.ts";
import { usageAt } from "./walk.ts";

export const WHY_STOPPED_OUTSIDE = "The check ran out of time on a loaded machine.";
export const REPORT_OF_RUN = { type: "ReportRun", ask: 0, usage: usageAt(1), session: "met-the-fault" };
export const stoppedOutside = {
  ...REPORT_OF_RUN,
  outcome: { kind: "blocked_outside", why: WHY_STOPPED_OUTSIDE },
};
export const refusedAtOnce = refusedAtOnceBy("tests");

export const verifyingFirstStep = (limits: Policy = TEST_POLICY) =>
  told(limits, planned(limits), start, ran).after;

export function roundKeptBy(state: StreamState): RefusedRound | undefined {
  const at = state.status === "parked" || state.status === "stopping" ? state.at : state;
  if (!("refusedRound" in at)) throw new Error(at.status);
  return at.refusedRound;
}
