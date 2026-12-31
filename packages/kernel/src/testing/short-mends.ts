import type { Policy } from "../policy/policy.ts";
import type { StreamState } from "../state/state.ts";
import { TEST_POLICY } from "./arbitraries.ts";
import { changed, checkingWholeChange, passed, ran, sealedWithChecksNext, start, told } from "./telling.ts";

export const refusedOverOneLine = {
  type: "ReportGates",
  ask: 0,
  outcome: {
    kind: "failed",
    gate: "mutation",
    detail: "1 went unnoticed.",
    certain: true,
    unnoticedChanges: {
      kind: "lines",
      lines: [{ path: "src/price.ts", line: 1, wrong: "`round();` left out" }],
    },
  },
};

export const passedByShortMend = {
  type: "ReportGates",
  ask: 0,
  outcome: { kind: "passed", mendWent: { kind: "short" } },
};

export const passedByWholeMend = {
  ...passed,
  outcome: { kind: "passed", mendWent: { kind: "whole", why: { kind: "still_unnoticed" } } },
};

export function sealingShortMend(limits: Policy = TEST_POLICY): StreamState {
  return told(limits, checkingWholeChange(limits), refusedOverOneLine, start, ran, passedByShortMend).after;
}

export function reviewingShortMend(limits: Policy = TEST_POLICY): StreamState {
  return told(limits, sealingShortMend(limits), sealedWithChecksNext, changed()).after;
}
