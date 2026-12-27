import type { DiagnosisOutcome, GateOutcome, StreamCommand } from "../work/commands.ts";
import type { PartOfBoros } from "../work/part-of-boros.ts";
import type { CommitId, Plan } from "../work/plan.ts";
import { type Finding, NO_USAGE } from "../work/run.ts";
import {
  CLASHING_WITH_TRUNK,
  DIAGNOSIS,
  FINDING,
  OUTSIDE_OF_A_STEP,
  PARTS_OF_BOROS,
} from "./walk-examples.ts";

export function baseReportedAt(turn: number, commit: CommitId) {
  return turn % 3 === 0 ? {} : { base: commit };
}

export function passedAt(turn: number, commit: CommitId): GateOutcome {
  const gates = [undefined, [], ["types", "tests"]][turn % 3];
  return {
    kind: "passed",
    ...(turn % 5 < 2 ? {} : { commit }),
    ...(gates === undefined ? {} : { gates }),
    ...(turn % 7 < 3 ? {} : { remote: true }),
  };
}

export function outsideOfSealAt(turn: number) {
  return turn % 2 === 0 ? { outside: OUTSIDE_OF_A_STEP } : {};
}

export function partOfBorosNamedAt(turn: number): { partOfBoros?: PartOfBoros } {
  const partOfBoros = PARTS_OF_BOROS[Math.floor(turn / 3) % PARTS_OF_BOROS.length];
  return turn % 3 !== 1 || partOfBoros === undefined ? {} : { partOfBoros };
}

export function findingAt(turn: number): Finding {
  return { ...FINDING, ...partOfBorosNamedAt(turn) };
}

export function findingsAgainstPlanAt(turn: number, steps: Plan): Finding[] {
  return [findingAt(turn), { ...findingAt(turn + 1), againstStep: turn % (steps.length + 1) }];
}

export function diagnosedAt(turn: number): DiagnosisOutcome {
  return { kind: "diagnosed", ...DIAGNOSIS, ...partOfBorosNamedAt(turn) };
}

export function couldNotRunAt(turn: number): GateOutcome {
  return { kind: "could_not_run", gate: "rules", detail: `The program said nothing at turn ${turn}.` };
}

type RunReport = Extract<StreamCommand, { readonly type: "ReportRun" }>;

export function runWithoutTurnAt(ran: Omit<RunReport, "outcome">, turn: number): RunReport {
  return {
    ...ran,
    usage: { ...ran.usage, turns: 0 },
    outcome: { kind: "failed", why: "the session could not start", ...partOfBorosNamedAt(turn) },
    session: `session-${turn}`,
  };
}

export function runsStoppedOutsideAt(ran: Omit<RunReport, "outcome">, turn: number): RunReport[] {
  const setup = { gate: "install", detail: `The program said nothing at turn ${turn}.` };
  const why = `Every program aborted at turn ${turn}.`;
  return [
    {
      ...ran,
      outcome: { kind: "out_of_reach", why: "only the commit message is left" },
      session: `session-${turn}`,
    },
    { type: "ReportRun", ask: ran.ask, usage: NO_USAGE, outcome: { kind: "setup_could_not_run", ...setup } },
    { ...ran, outcome: { kind: "blocked_outside", why }, session: `session-${turn}` },
  ];
}

type IntegrationReport = Extract<StreamCommand, { readonly type: "ReportIntegration" }>;

export function integrationReportsAt(
  ask: number,
  turn: number,
  commits: { readonly merged: CommitId; readonly rebased: CommitId },
): IntegrationReport[] {
  const clashing = turn % 2 === 0 ? { clashing: CLASHING_WITH_TRUNK } : {};
  return [
    { type: "ReportIntegration", ask, outcome: { kind: "merged", commit: commits.merged } },
    { type: "ReportIntegration", ask, outcome: { kind: "rebased", head: commits.rebased } },
    { type: "ReportIntegration", ask, outcome: { kind: "conflict", ...clashing } },
  ];
}
