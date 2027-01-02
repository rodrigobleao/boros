import type { GateOutcome } from "@boros/kernel";
import type { IsWaitGivenUp } from "../agent/closing.ts";
import type { EffectRef } from "../agent/run-contract.ts";
import type { GateRequest } from "../ports.ts";
import type { GateSpec } from "../project/project.ts";
import { replaceLinesThatHoldKeys } from "../shared/lines-that-hold-keys.ts";

export const PATCH_VARIABLE = "BOROS_PATCH";
export const MAX_FIRST_LINES_OF_GATE = 20;
export const MAX_FIRST_LINES_OF_GATE_CHARS = 2_000;

export type GateOfRound = GateSpec & {
  readonly unheld?: boolean;
  readonly judgesNoWork?: boolean;
  readonly lostStartsOfItsRun?: number;
};

export type EndingOfGate =
  | { readonly kind: "exited"; readonly exitCode: number }
  | { readonly kind: "timed_out" }
  | { readonly kind: "signalled"; readonly exitCode: number | null }
  | { readonly kind: "never_started"; readonly why: string };

type LeftByFailedGate = {
  readonly gate: string;
  readonly firstLines: string;
  readonly refusals?: readonly string[];
};

export type GateEvidence = LeftByFailedGate &
  (
    | { readonly kind: "failed"; readonly ending: Exclude<EndingOfGate, { kind: "never_started" }> }
    | { readonly kind: "could_not_run"; readonly ending: EndingOfGate }
  );

export type WithoutTimes<Outcome> = Outcome extends unknown ? Omit<Outcome, "times"> : never;

export type OutcomeOfGateNotPassed = WithoutTimes<Exclude<GateOutcome, { kind: "passed" }>>;

export type TimeOfGate = {
  readonly gate: string;
  readonly indexInRound: number;
  readonly tookMs?: number | undefined;
  readonly limitMs: number;
};

export type EndingOfRound = (
  | WithoutTimes<Extract<GateOutcome, { kind: "passed" }>>
  | (OutcomeOfGateNotPassed & { readonly indexInRound: number })
) & { readonly times: readonly TimeOfGate[] };

export function tellTimesMeasured(ofRound: readonly TimeOfGate[]): Pick<GateOutcome, "times"> {
  const times = ofRound.flatMap(({ gate, tookMs, limitMs }) =>
    tookMs === undefined ? [] : [{ gate, tookMs, limitMs }],
  );
  return times.length === 0 ? {} : { times };
}

export class RoundCutShort extends Error {}

export interface GateRunner {
  runRound(request: GateRequest, isGivenUp?: IsWaitGivenUp): Promise<EndingOfRound>;
  evidenceOfFailedGate(request: GateRequest, isGivenUp?: IsWaitGivenUp): Promise<GateEvidence | undefined>;
  forgetRound(ref: EffectRef): Promise<void>;
}

export function cutToFirstLinesOfGate(printed: string): string {
  const lines = replaceLinesThatHoldKeys(printed).trimEnd().split(/\r?\n/).slice(0, MAX_FIRST_LINES_OF_GATE);
  return lines.join("\n").slice(0, MAX_FIRST_LINES_OF_GATE_CHARS);
}
