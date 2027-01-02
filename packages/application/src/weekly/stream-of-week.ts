import { type Instant, InstantSchema, type StreamId, type StreamState, type Tier } from "@boros/kernel";
import { changedNothing, intentOfRequest, sessionsOf, stateOf, usageOf } from "../log/history.ts";
import { countStepsOfLastPlan, isCostOfEverySessionKnown } from "../log/merged-streams.ts";
import type { StoredEvent } from "../ports.ts";
import type { Days } from "../readings/signal.ts";
import { ownerStepsOf } from "../reports/report.ts";
import { countReworkOfStreams } from "../reports/report-rework.ts";
import { measureTimesOfStream, type TimesOfStream } from "./stream-times.ts";

const BEFORE_ANY_EVENT = InstantSchema.parse(0);

type History = readonly StoredEvent[];

export type WorkOfStream = TimesOfStream & {
  readonly sessions: number;
  readonly attempts: number;
  readonly refusals: Readonly<Record<string, number>>;
  readonly reviews: number;
  readonly clashes: number;
  readonly personActs: number;
  readonly costMicroUsd: number;
};

export type StreamOfWeek = WorkOfStream & {
  readonly stream: StreamId;
  readonly status: StreamState["status"];
  readonly whereItStands: string;
  readonly isMergedAtFirstTry: boolean;
  readonly isChangeEmpty: boolean;
  readonly steps: number;
  readonly tier: Tier | undefined;
  readonly isWholeCostKnown: boolean;
  readonly forecastMicroUsd: number | undefined;
  readonly requestChars: number;
  readonly lastEventAt: Instant;
};

export function keepEventsOfDays(history: History, { since, until }: Days): History {
  return history.filter(({ meta }) => meta.occurredAt > since && meta.occurredAt <= until);
}

function countRefusalsOfEachGate(events: History): Record<string, number> {
  const refusals: Record<string, number> = {};
  for (const { body } of events) {
    if (body.type === "GatesFailed") refusals[body.gate] = (refusals[body.gate] ?? 0) + 1;
  }
  return refusals;
}

export function countWorkInDays(history: History, days: Days): WorkOfStream {
  const events = keepEventsOfDays(history, days);
  const { resumed, authorized, cancelled } = ownerStepsOf(events);
  return {
    ...measureTimesOfStream(history, days),
    sessions: sessionsOf(events),
    attempts: events.filter(({ body }) => body.type === "RunStarted").length,
    refusals: countRefusalsOfEachGate(events),
    reviews: events.filter(({ body }) => body.type === "ReviewPassed" || body.type === "ReviewRejected")
      .length,
    clashes: countReworkOfStreams([events], []).retriesForTrunkClash,
    personActs: resumed + authorized + cancelled,
    costMicroUsd: usageOf(events).costMicroUsd,
  };
}

function findForecastOfFirstPlan(history: History): number | undefined {
  const [first] = history.flatMap(({ body }) => (body.type === "StreamPlanned" ? [body.forecast] : []));
  return first?.costMicroUsd;
}

function findTierOfChange(history: History): Tier | undefined {
  return history.flatMap(({ body }) => (body.type === "ChangeAssessed" ? [body.tier] : [])).at(-1);
}

function describeWhereStreamStands(state: StreamState, isMergedAtFirstTry: boolean, isChangeEmpty: boolean) {
  if (state.status === "parked") return `parked as ${state.reason}`;
  if (state.status !== "merged") return state.status;
  const howItEntered = isMergedAtFirstTry ? "merged at the first try" : "merged";
  return isChangeEmpty ? `${howItEntered} with an empty change` : howItEntered;
}

export function describeStreamUpTo(until: Instant, whole: History): StreamOfWeek[] {
  const days = { since: BEFORE_ANY_EVENT, until };
  const history = keepEventsOfDays(whole, days);
  const state = stateOf(history);
  const isMergedAtFirstTry =
    state.status === "merged" && countReworkOfStreams([], [history]).mergedWithoutRetryOrNewPlan > 0;
  const isChangeEmpty = changedNothing(history);
  return history.slice(-1).map(({ meta }) => ({
    ...countWorkInDays(history, days),
    stream: meta.stream,
    status: state.status,
    whereItStands: describeWhereStreamStands(state, isMergedAtFirstTry, isChangeEmpty),
    isMergedAtFirstTry,
    isChangeEmpty,
    steps: countStepsOfLastPlan(history),
    tier: findTierOfChange(history),
    isWholeCostKnown: isCostOfEverySessionKnown(history),
    forecastMicroUsd: findForecastOfFirstPlan(history),
    requestChars: intentOfRequest(history)?.length ?? 0,
    lastEventAt: meta.occurredAt,
  }));
}
