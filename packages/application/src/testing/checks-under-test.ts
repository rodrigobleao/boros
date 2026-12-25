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

export const WHY = "3 tests failed in the cart";

export const LONG_NAME = "build / test (ubuntu-latest, node 22, pnpm 9, postgres 16) / ".padEnd(200, "x");

export const LONG_NAME_GATE = "build / test (ubuntu-latest, node 22, pnpm 9, postgres [cut]";

export function refusalOf(outcome: GateOutcome): { gate: string; detail: string } {
  if (outcome.kind !== "failed") throw new Error("The checks did not refuse the work.");
  return { gate: outcome.gate, detail: outcome.detail };
}

export function failureOf(judgement: Promise<GateOutcome>): Promise<string | undefined> {
  return judgement.then(
    () => undefined,
    (thrown: unknown) => String(thrown),
  );
}
