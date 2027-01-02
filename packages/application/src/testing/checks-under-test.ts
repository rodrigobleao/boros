import type { CommitId, GateOutcome, Place } from "@boros/kernel";
import type { RemoteChecks } from "../gates/remote-checks.ts";
import type { ProjectConfig } from "../project/project.ts";
import type { RanCheck } from "./checks.ts";
import type { RanOnSchedule } from "./scheduled-checks.ts";

export type ChecksUnderTest = {
  readonly checks: RemoteChecks;
  readonly project: ProjectConfig;
  commit(checks: readonly RanCheck[]): CommitId | Promise<CommitId>;
  readonly earlierRun: Place;
  trunkThatRan(checks: readonly RanCheck[]): CommitId | Promise<CommitId>;
  trunkThatStood(checks: readonly RanCheck[]): CommitId | Promise<CommitId>;
  failNextReadings(readings: number): void;
  withholdWhatChecksPrinted(isWithheld: boolean): void;
  ranOnSchedule(runs: readonly RanOnSchedule[]): void | Promise<void>;
  readonly startedOver?: () => number | Promise<number>;
};

export type MakeChecks = () => ChecksUnderTest | Promise<ChecksUnderTest>;

export const WHY = "3 tests failed in the cart";

export function refusalOf(outcome: GateOutcome): { gate: string; detail: string } {
  if (outcome.kind !== "failed") throw new Error("The checks did not refuse the work.");
  return { gate: outcome.gate, detail: outcome.detail };
}

export function failureOf(judgement: Promise<unknown>): Promise<string | undefined> {
  return judgement.then(
    () => undefined,
    (thrown: unknown) => String(thrown),
  );
}
