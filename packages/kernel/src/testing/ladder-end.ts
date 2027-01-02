import { saidWithoutNewPlan } from "../decide/decide-ladder.ts";
import { evolve } from "../evolve/evolve.ts";
import type { CauseLiesIn } from "../plan/part-of-boros.ts";
import type { AttemptsExhaustedFailure } from "../plan/run.ts";
import type { Policy } from "../policy/policy.ts";
import { PolicySchema } from "../policy/policy.ts";
import { describeStepFailure } from "../retry/ladder.ts";
import { roundAnsweredBy } from "../state/decision.ts";
import type { StreamEvent } from "../state/events.ts";
import { towardsTheTrunk } from "../state/evolution.ts";
import type { Movement } from "../state/movement.ts";
import type { StreamState } from "../state/state.ts";
import {
  changed,
  clashed,
  gaveUp,
  NAMED_CHANGES,
  noDiagnosis,
  noPlan,
  passed,
  planned,
  ran,
  sealed,
  sealedWithChecksNext,
  start,
  TWO_STEPS,
  told,
} from "./telling.ts";
import type { Turn } from "./walk.ts";

export const WRITER_ROUTE = { runtime: "writer" };
export const DIAGNOSER_ROUTE = { runtime: "claude", model: "the-strongest" };
export const PLANNER_OF_LADDER = { runtime: "claude", model: "the-planner" };

export function policyOfLadder(rest: object = {}, routes: object = {}): Policy {
  return PolicySchema.parse({
    maxAttemptsPerStep: 2,
    gates: { rerunsOnFailure: 0 },
    replan: { times: 0 },
    ...rest,
    routes: { implement: WRITER_ROUTE, plan: PLANNER_OF_LADDER, ...routes },
  });
}

export type LadderEnd = {
  readonly limits: Policy;
  readonly failure: AttemptsExhaustedFailure;
  readonly stood: StreamState;
  readonly question: StreamEvent;
  readonly asked: StreamState;
  readonly parkedToday: Extract<StreamState, { status: "parked" }>;
};

function causeNamedBefore(stood: StreamState): CauseLiesIn {
  const part = "partOfBoros" in stood ? stood.partOfBoros : undefined;
  return part === undefined ? { kind: "work" } : { kind: "boros", part };
}

function leaveOtherRoundOf({ before, command }: Turn): StreamState {
  const isClash = command.type === "ReportIntegration";
  if (isClash && before.status === "reverifying") return towardsTheTrunk(before);
  return "ask" in command ? (roundAnsweredBy(before, command.ask) ?? before) : before;
}

export function ladderEndOf(turn: Turn, limits: Policy): LadderEnd | undefined {
  const { events } = turn;
  const question = events.at(-1);
  if (question?.type !== "AnalystAskedAtLadderEnd") return undefined;
  const stood = events.slice(0, -1).reduce(evolve, leaveOtherRoundOf(turn));
  const words = describeStepFailure(question.feedback);
  const detail = stood.status === "replanning" ? saidWithoutNewPlan(words) : words;
  const parkedToday = evolve(stood, {
    type: "StreamParked",
    reason: "attempts_exhausted",
    detail,
    causeLiesIn: causeNamedBefore(stood),
  });
  if (parkedToday.status !== "parked") return undefined;
  return {
    limits,
    failure: question.feedback,
    stood,
    question,
    asked: evolve(stood, question),
    parkedToday,
  };
}

export function ladderEndAfter(limits: Policy, state: StreamState, ...commands: object[]): LadderEnd {
  const turn = told(limits, state, ...commands);
  const end = ladderEndOf(turn, limits);
  if (end === undefined) throw new Error(`The ladder did not end: the stream is ${turn.after.status}.`);
  return end;
}

export const refusedOn = (detail: string, gate = "tests") => ({
  type: "ReportGates",
  ask: 0,
  outcome: { kind: "failed", gate, detail, certain: true },
});
export const roundRefusedOn = (detail: string) => [start, ran, refusedOn(detail)];
export const clashedIn = (...paths: string[]) => ({
  ...clashed,
  outcome: { kind: "conflict", clashing: { count: paths.length, paths } },
});
export const roundClashedIn = (...paths: string[]) => [
  start,
  ran,
  passed,
  sealed,
  changed(NAMED_CHANGES.text),
  clashedIn(...paths),
];

export const LADDER_LIMITS = policyOfLadder();
const WITH_DIAGNOSIS = policyOfLadder({}, { diagnose: DIAGNOSER_ROUTE });
const WITH_NEW_PLAN = policyOfLadder({ replan: { times: 1 } });

const roundOfRun = [start, gaveUp];
const roundOfWholeChange = [
  start,
  ran,
  passed,
  sealedWithChecksNext,
  refusedOn("src/b.ts:2 is wrong", "lint"),
];
const twice = (round: readonly object[]) => [...round, ...round];

export const atSecondStep = (limits: Policy) =>
  told(limits, planned(limits, TWO_STEPS), start, ran, passed, sealed).after;

const endAtSecondStep = (limits: Policy, ...commands: object[]) =>
  ladderEndAfter(limits, atSecondStep(limits), ...commands);

export const LADDER_ENDS = {
  running: endAtSecondStep(LADDER_LIMITS, ...twice(roundOfRun)),
  verifying: endAtSecondStep(LADDER_LIMITS, ...twice(roundRefusedOn("src/a.ts:1 is wrong"))),
  checking: endAtSecondStep(LADDER_LIMITS, ...twice(roundOfWholeChange)),
  integrating: endAtSecondStep(LADDER_LIMITS, ...twice(roundClashedIn("src/c.ts"))),
  diagnosing: endAtSecondStep(WITH_DIAGNOSIS, ...twice(roundOfRun), noDiagnosis),
  replanning: endAtSecondStep(WITH_NEW_PLAN, ...twice(roundRefusedOn("src/a.ts:1 is wrong")), noPlan),
};

export function movementOf(state: StreamState): Movement {
  const holder = state.status === "parked" ? state.at : state;
  if (!("movement" in holder)) throw new Error(`A stream that is ${state.status} holds nothing that moved.`);
  return holder.movement;
}

export function withoutWhatAnswerChanges(state: StreamState): object {
  const mayChange = { spentMicroUsd: undefined, ask: undefined, otherHolds: undefined, movement: undefined };
  return {
    ...state,
    ...mayChange,
    lastAsk: undefined,
    partOfBoros: undefined,
    wasRequestCalledInvalid: undefined,
    urgent: undefined,
    comparedWithTrunk: undefined,
  };
}
