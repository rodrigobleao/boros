import type { GateOutcome, StreamCommand } from "../work/commands.ts";
import type { CommitId, Plan } from "../work/plan.ts";
import { type Finding, NO_USAGE } from "../work/run.ts";
import { CLASHING_WITH_TRUNK, FINDING, OUTSIDE_OF_A_STEP } from "./walk-examples.ts";

export function baseReportedAt(turn: number, commit: CommitId) {
  return turn % 3 === 0 ? {} : { base: commit };
}

function passedAt(turn: number, commit: CommitId): GateOutcome {
  const gates = [undefined, [], ["types", "tests"]][turn % 3];
  return {
    kind: "passed",
    ...(turn % 5 < 2 ? {} : { commit }),
    ...(gates === undefined ? {} : { gates }),
    ...(turn % 7 < 3 ? {} : { remote: true }),
  };
}

export function sealReportAt(turn: number, ask: number, commit: CommitId): StreamCommand {
  return {
    type: "ReportSeal",
    ask,
    commit,
    ...(turn % 2 === 0 ? { outside: OUTSIDE_OF_A_STEP } : {}),
    ...(turn % 3 === 0 ? {} : { checksNext: true }),
  };
}

export function findingsAgainstPlanAt(turn: number, steps: Plan): Finding[] {
  return [FINDING, { ...FINDING, againstStep: turn % (steps.length + 1) }];
}

function refusedAt(turn: number): GateOutcome {
  return { kind: "failed", gate: "tests", detail: `1 test failed at turn ${turn}` };
}

function couldNotRunAt(turn: number): GateOutcome {
  return { kind: "could_not_run", gate: "rules", detail: `The program said nothing at turn ${turn}.` };
}

export function gatesReportsAt(
  turn: number,
  ask: number,
  commit: CommitId,
  awaits: "gates" | "checks",
): StreamCommand[] {
  const ofTheRound = [passedAt(turn, commit), refusedAt(turn), couldNotRunAt(turn)].map(
    (outcome) => ({ type: "ReportGates", ask, outcome }) as const,
  );
  return awaits === "checks" ? ofTheRound : [...ofTheRound, { type: "ReportLocalGatesPassed", ask }];
}

type RunReport = Extract<StreamCommand, { readonly type: "ReportRun" }>;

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

export function runPastLimitAt(ran: Omit<RunReport, "outcome">, turn: number): RunReport {
  const commandsMs = [undefined, 2_340_000, 1_260_000][turn % 3];
  const usage = { ...ran.usage, durationMs: 3_600_000, ...(commandsMs === undefined ? {} : { commandsMs }) };
  const why = `The run passed its time limit at turn ${turn}.`;
  return { ...ran, usage, outcome: { kind: "past_limit", why }, session: `session-${turn}` };
}
