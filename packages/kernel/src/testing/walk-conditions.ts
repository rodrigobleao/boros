import type { PartOfBoros } from "../plan/part-of-boros.ts";
import type { CommitId, Plan } from "../plan/plan.ts";
import { type Finding, NO_USAGE, type RunUsage } from "../plan/run.ts";
import type { MergedStream, PolicyAndMergedStreams } from "../policy/forecast.ts";
import type { Policy } from "../policy/policy.ts";
import type { Held } from "../policy/request.ts";
import { type StreamId, StreamIdSchema } from "../shared/ids.ts";
import type { Instant } from "../shared/instant.ts";
import type {
  AnalysisOutcome,
  DiagnosisOutcome,
  GateOutcome,
  Postponed,
  StreamCommand,
} from "../state/commands.ts";
import { isToldToGivePlace } from "../state/decision.ts";
import { hasAnythingMovedSinceAnyAnalyst } from "../state/movement.ts";
import { canGoOnPastForecast, groundsToGoOnPastForecast } from "../state/progress.ts";
import type { AnalyzingAtLadderEnd, AnalyzingPastForecast, AtWork } from "../state/state.ts";
import {
  CLASHING_WITH_TRUNK,
  DIAGNOSIS,
  FINDING,
  OUTSIDE_OF_A_STEP,
  PARTS_OF_BOROS,
} from "./walk-examples.ts";
import { mendWentAt, mendWentWholeAt, unnoticedChangesAt } from "./walk-mends.ts";

// why: a walk whose runs all cost little seldom passes its forecast, and one whose runs all cost a lot does little else; held by "usually cost little, and now and then a lot"
const COSTLY_EVERY = 6;
const COSTLY_MICRO_USD = 1_500_000;
const USUAL_MICRO_USD = 20_000;

export function usageAt(turn: number): RunUsage {
  const costMicroUsd = turn % COSTLY_EVERY === 0 ? COSTLY_MICRO_USD : USUAL_MICRO_USD;
  return { ...NO_USAGE, inputTokens: turn, outputTokens: 1, costMicroUsd, turns: 1 };
}

const TWO_MERGED_STREAMS: readonly MergedStream[] = [
  { steps: 1, costMicroUsd: 100_000 },
  { steps: 3, costMicroUsd: 90_000 },
];
const LONGEST_PLAN_OF_WALK_STEPS = 4;
const SIX_MERGED_STREAMS_OF_EACH_LENGTH: readonly MergedStream[] = Array.from(
  { length: 6 * LONGEST_PLAN_OF_WALK_STEPS },
  (_, place) => ({
    steps: 1 + (place % LONGEST_PLAN_OF_WALK_STEPS),
    costMicroUsd: 10_000 * (place + 1),
  }),
);

function policyAfterMergesAt(policy: Policy, choice: number): PolicyAndMergedStreams {
  const mergedStreams = [undefined, TWO_MERGED_STREAMS, SIX_MERGED_STREAMS_OF_EACH_LENGTH][choice % 3];
  return mergedStreams === undefined ? policy : { ...policy, mergedStreams };
}

export const WALKED = StreamIdSchema.parse("walked");

const SETS_OF_NAMES_TAKEN: readonly (readonly string[])[] = [
  [],
  ["walked-1"],
  ["walked-2", "walked-2-1", "another"],
  ["walked-5"],
];
const NAMES_TAKEN: readonly ReadonlySet<StreamId>[] = SETS_OF_NAMES_TAKEN.map(
  (names) => new Set(names.map((name) => StreamIdSchema.parse(name))),
);

export function heldAt(policy: Policy, choice: number): Held {
  const existingStreams = NAMES_TAKEN[choice % NAMES_TAKEN.length] ?? new Set();
  return { ...policyAfterMergesAt(policy, choice), streamNames: { ownStream: WALKED, existingStreams } };
}

export function baseReportedAt(turn: number, commit: CommitId) {
  return turn % 3 === 0 ? {} : { base: commit };
}

function trunkUnderAt(turn: number, commit: CommitId) {
  return turn % 11 < 4 ? {} : { trunkUnder: commit };
}

function passedAt(turn: number, commit: CommitId): GateOutcome {
  const gates = [undefined, [], ["types", "tests"]][turn % 3];
  return {
    kind: "passed",
    ...(turn % 5 < 2 ? {} : { commit }),
    ...(gates === undefined ? {} : { gates }),
    ...(turn % 7 < 3 ? {} : { remote: true }),
    ...trunkUnderAt(turn, commit),
    ...mendWentAt(turn),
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

export function partOfBorosNamedAt(turn: number): { partOfBoros?: PartOfBoros } {
  const partOfBoros = PARTS_OF_BOROS[Math.floor(turn / 3) % PARTS_OF_BOROS.length];
  return turn % 3 !== 1 || partOfBoros === undefined ? {} : { partOfBoros };
}

function findingAt(turn: number): Finding {
  const needsCurrentTrunk = turn % 2 === 0 ? {} : ({ needsCurrentTrunk: true } as const);
  return { ...FINDING, ...needsCurrentTrunk, ...partOfBorosNamedAt(turn) };
}

export function findingsAgainstWorkAt(turn: number): Finding[] {
  return [findingAt(turn)];
}

export function findingsAgainstPlanAt(turn: number, steps: Plan): Finding[] {
  return [findingAt(turn), { ...findingAt(turn + 1), againstStep: turn % (steps.length + 1) }];
}

export function diagnosedAt(turn: number): DiagnosisOutcome {
  return { kind: "diagnosed", ...DIAGNOSIS, ...partOfBorosNamedAt(turn) };
}

function refusedAt(turn: number, commit: CommitId): GateOutcome {
  const detail = `1 test failed at turn ${turn}`;
  return {
    kind: "failed",
    gate: "tests",
    detail,
    ...trunkUnderAt(turn, commit),
    ...unnoticedChangesAt(turn),
  };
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
  const ofTheRound = [passedAt(turn, commit), refusedAt(turn, commit), couldNotRunAt(turn)].map(
    (outcome) => ({ type: "ReportGates", ask, outcome }) as const,
  );
  if (awaits === "checks") return ofTheRound;
  return [...ofTheRound, { type: "ReportLocalGatesPassed", ask, ...mendWentWholeAt(turn) }];
}

export const CALLED_INVALID = {
  kind: "invalid_request",
  why: "messages.3: tool_use ids were found without tool_result blocks",
} as const;

const LEFT_TO_SPEND_BY_ANALYST_OF_WALK_MICRO_USD = 600_000;

function sessionsNotTaken(
  { standsInFor }: AnalyzingAtLadderEnd | AnalyzingPastForecast,
  postponed: Postponed,
): AnalysisOutcome[] {
  const oftenEnoughToGoBackToItsOwnRoute = standsInFor === undefined ? [] : [postponed, postponed];
  return [...oftenEnoughToGoBackToItsOwnRoute, postponed, CALLED_INVALID];
}

function outcomesAtLadderEnd(state: AnalyzingAtLadderEnd, postponed: Postponed): AnalysisOutcome[] {
  const { movement, allSealed } = state;
  const goOn = { kind: "go_on_anew", why: "Each round was refused on other lines." } as const;
  const stop = { kind: "stop", why: "The same line is refused in every round." } as const;
  const replan = { kind: "replan", why: "The step asks for two things at once." } as const;
  const bringsNoNewPlan = hasAnythingMovedSinceAnyAnalyst(movement) ? goOn : stop;
  return [
    bringsNoNewPlan === goOn || allSealed ? bringsNoNewPlan : replan,
    bringsNoNewPlan,
    goOn,
    stop,
    replan,
    { kind: "end", why: "What is left costs more than it is worth." },
    { kind: "failed", why: "the analyst gave no answer" },
    ...sessionsNotTaken(state, postponed),
  ];
}

export function analysesAt(
  ask: number,
  ended: EndedSession,
  state: AnalyzingPastForecast | AnalyzingAtLadderEnd,
  postponed: Postponed,
): StreamCommand[] {
  const outcomes =
    state.question === "ladder_end"
      ? outcomesAtLadderEnd(state, postponed)
      : outcomesPastForecast(state, ended.usage, postponed);
  return outcomes.map((outcome) => ({ type: "ReportAnalysis", ask, outcome, ...ended }));
}

function outcomesPastForecast(
  state: AnalyzingPastForecast,
  usage: RunUsage,
  postponed: Postponed,
): AnalysisOutcome[] {
  const { spentMicroUsd, allSealed } = state;
  const spent = spentMicroUsd + usage.costMicroUsd;
  const forecastMicroUsd = spent + LEFT_TO_SPEND_BY_ANALYST_OF_WALK_MICRO_USD;
  const goOn = { kind: "go_on", forecastMicroUsd, why: "Only the tests are left." } as const;
  const end = { kind: "end", why: "What is left costs more than it is worth." } as const;
  const replan = { kind: "replan", why: "Each step left builds what the first one built." } as const;
  const canGoOn = canGoOnPastForecast(groundsToGoOnPastForecast(state));
  const movesOn = canGoOn ? goOn : allSealed ? end : replan;
  const bringsNoNewPlan = canGoOn ? goOn : end;
  return [
    movesOn,
    bringsNoNewPlan,
    goOn,
    { ...goOn, forecastMicroUsd: spent, why: "Nothing more is needed." },
    end,
    replan,
    { kind: "failed", why: "the analyst gave no answer" },
    ...sessionsNotTaken(state, postponed),
  ];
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

export function givingPlaceAt(state: AtWork, turn: number, now: Instant): StreamCommand[] {
  const givePlace = { type: "GivePlace", ...(turn % 2 === 0 ? { toldAt: now } : {}) } as const;
  if (!isToldToGivePlace(state)) return [givePlace];
  const neverBegan = "the session was refused its start";
  return [givePlace, { type: "ReportEffectFailure", ask: state.ask, why: neverBegan, agentNotBegun: true }];
}

type EndedSession = { readonly usage: RunUsage; readonly session?: string };

export function endedSessionAt(turn: number): EndedSession {
  return { usage: usageAt(turn), ...(turn % 2 === 0 ? { session: `session-${turn}` } : {}) };
}

type IntegrationReport = Extract<StreamCommand, { readonly type: "ReportIntegration" }>;

export function integrationReportsAt(
  ask: number,
  turn: number,
  commits: { readonly merged: CommitId; readonly rebased: CommitId; readonly trunk: CommitId },
): IntegrationReport[] {
  const onto = turn % 3 === 0 ? {} : { onto: commits.trunk };
  const clashing = turn % 2 === 0 ? { clashing: CLASHING_WITH_TRUNK } : {};
  return [
    { type: "ReportIntegration", ask, outcome: { kind: "merged", commit: commits.merged } },
    { type: "ReportIntegration", ask, outcome: { kind: "rebased", head: commits.rebased, ...onto } },
    { type: "ReportIntegration", ask, outcome: { kind: "conflict", ...clashing } },
    { type: "ReportIntegration", ask, outcome: { kind: "gates_next" } },
  ];
}

export function lastGatesReportsAt(
  turn: number,
  ask: number,
  commit: CommitId,
  trunk: CommitId,
): StreamCommand[] {
  const commits = { merged: commit, rebased: commit, trunk };
  const ofMovedTrunk = integrationReportsAt(ask, turn, commits).filter(
    ({ outcome }) => outcome.kind === "rebased" || outcome.kind === "conflict",
  );
  return [...gatesReportsAt(turn, ask, commit, "checks"), ...ofMovedTrunk];
}

export function runPastLimitAt(ran: Omit<RunReport, "outcome">, turn: number): RunReport {
  const commandsMs = [undefined, 2_340_000, 1_260_000][turn % 3];
  const usage = { ...ran.usage, durationMs: 3_600_000, ...(commandsMs === undefined ? {} : { commandsMs }) };
  const why = `The run passed its time limit at turn ${turn}.`;
  return { ...ran, usage, outcome: { kind: "past_limit", why }, session: `session-${turn}` };
}
