import type { CommitId, GateOutcome } from "@boros/kernel";
import type { ProjectConfig } from "../project.ts";
import type { RemoteChecks } from "../remote-checks.ts";
import type { RanCheck } from "./checks.ts";

export type ChecksUnderTest = {
  readonly checks: RemoteChecks;
  readonly project: ProjectConfig;
  commit(checks: readonly RanCheck[]): CommitId | Promise<CommitId>;
  readonly startedOver?: () => number | Promise<number>;
};

export const REFUSAL_AS_A_CHECK_PRINTS_IT = "3 tests failed in the cart";

export const MATRIX_JOB_NAME_LONGER_THAN_GATE_NAMES =
  "build / test (ubuntu-latest, node 22, pnpm 9, postgres 16) / ".padEnd(200, "x");

export const GATE_NAME_OF_MATRIX_JOB_WRITTEN_OUT =
  "build / test (ubuntu-latest, node 22, pnpm 9, postgres [cut]";

export function gateAndDetailOfRefusal(outcome: GateOutcome): { gate: string; detail: string } {
  if (outcome.kind !== "failed") throw new Error("The checks did not refuse the work.");
  return { gate: outcome.gate, detail: outcome.detail };
}

export function messageOfFailedJudgement(judgement: Promise<GateOutcome>): Promise<string | undefined> {
  return judgement.then(
    () => undefined,
    (thrown: unknown) => String(thrown),
  );
}
