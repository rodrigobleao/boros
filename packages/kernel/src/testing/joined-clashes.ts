import type { Policy } from "../policy/policy.ts";
import type { StreamState } from "../state/state.ts";
import { TEST_POLICY } from "./arbitraries.ts";
import { approved, passedHere, reviewing, SEALED, told } from "./telling.ts";
import { commitNumber } from "./walk.ts";
import { CLASHING_WITH_TRUNK } from "./walk-examples.ts";

export const JOINED_HEAD = commitNumber(21);
export const TRUNK_UNDER_JOINING = commitNumber(22);
export const COMMITS_OF_JOINING = { head: JOINED_HEAD, from: SEALED, onto: TRUNK_UNDER_JOINING };
export const JOINING = { ...COMMITS_OF_JOINING, files: CLASHING_WITH_TRUNK };

export const joinedFrom = (from: string) => ({
  type: "ReportIntegration",
  ask: 0,
  outcome: { kind: "joined", ...JOINING, from },
});
export const joined = joinedFrom(SEALED);

export function readyToEnter(limits: Policy = TEST_POLICY): StreamState {
  return told(limits, reviewing(limits), approved).after;
}

export function joiningJudgedByGates(limits: Policy = TEST_POLICY): StreamState {
  return told(limits, readyToEnter(limits), joined).after;
}

export function joiningBeingRead(
  limits: Policy = TEST_POLICY,
  passedGates: object = passedHere,
): StreamState {
  return told(limits, joiningJudgedByGates(limits), passedGates).after;
}
