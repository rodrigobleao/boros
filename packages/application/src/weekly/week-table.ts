import { InstantSchema, MS_PER_DAY } from "@boros/kernel";
import { leaveOutEventsBesideWork } from "../log/events-left-out.ts";
import type { StoredEvent } from "../ports.ts";
import type { Days } from "../readings/signal.ts";
import type { NumberOfWeek } from "../readings/week-reading.ts";
import {
  countWorkInDays,
  describeStreamUpTo,
  keepEventsOfDays,
  type StreamOfWeek,
  type WorkOfStream,
} from "./stream-of-week.ts";

export const MOST_WEEKS_BEFORE = 4;
const DAYS_LOOKED_AT_BEFORE_WEEK = 28;

type Histories = readonly (readonly StoredEvent[])[];

export type SumsOfWeek = Readonly<Record<NumberOfWeek, number>>;
export type WeekSummed = { readonly days: Days; readonly sums: SumsOfWeek };

export type WeekTable = WeekSummed & {
  readonly streams: readonly StreamOfWeek[];
  readonly weeksBefore: readonly WeekSummed[];
};

type StreamInWeek = {
  readonly whole: StreamOfWeek;
  readonly inWeek: WorkOfStream;
  readonly enteredTrunk: boolean;
};

const sumOf = (values: readonly number[]): number => values.reduce((total, value) => total + value, 0);

export const sumOfEach = (counts: Readonly<Record<string, number>>): number => sumOf(Object.values(counts));

const ONE_FOR_EACH = 1;

function countOneWhen(isCounted: boolean): number {
  return isCounted ? ONE_FOR_EACH : 0;
}

const NUMBERS_OF_STREAM: Readonly<Record<NumberOfWeek, (stream: StreamInWeek) => number>> = {
  streams: () => ONE_FOR_EACH,
  merged: ({ enteredTrunk }) => countOneWhen(enteredTrunk),
  mergedAtFirstTry: ({ enteredTrunk, whole }) => countOneWhen(enteredTrunk && whole.isMergedAtFirstTry),
  parked: ({ whole }) => countOneWhen(whole.status === "parked"),
  sessions: ({ inWeek }) => inWeek.sessions,
  attempts: ({ inWeek }) => inWeek.attempts,
  refusals: ({ inWeek }) => sumOfEach(inWeek.refusals),
  reviews: ({ inWeek }) => inWeek.reviews,
  clashes: ({ inWeek }) => inWeek.clashes,
  personActs: ({ inWeek }) => inWeek.personActs,
  workedMs: ({ inWeek }) => inWeek.workedMs,
  waitedMs: ({ inWeek }) => sumOfEach(inWeek.waitedMs),
  costMicroUsd: ({ inWeek }) => inWeek.costMicroUsd,
  pastForecast: ({ whole }) =>
    countOneWhen(whole.forecastMicroUsd !== undefined && whole.costMicroUsd > whole.forecastMicroUsd),
};

function listStreamsOfWeek(histories: Histories, days: Days): StreamInWeek[] {
  return histories.flatMap((history) => {
    const events = keepEventsOfDays(history, days);
    if (events.length === 0) return [];
    return describeStreamUpTo(days.until, history).map((whole) => ({
      whole,
      inWeek: countWorkInDays(history, days),
      enteredTrunk: events.some(({ body }) => body.type === "StreamMerged"),
    }));
  });
}

function sumStreamsOfWeek(streams: readonly StreamInWeek[]): SumsOfWeek {
  const sumNumber = (number: NumberOfWeek): number => sumOf(streams.map(NUMBERS_OF_STREAM[number]));
  return {
    streams: sumNumber("streams"),
    merged: sumNumber("merged"),
    mergedAtFirstTry: sumNumber("mergedAtFirstTry"),
    parked: sumNumber("parked"),
    sessions: sumNumber("sessions"),
    attempts: sumNumber("attempts"),
    refusals: sumNumber("refusals"),
    reviews: sumNumber("reviews"),
    clashes: sumNumber("clashes"),
    personActs: sumNumber("personActs"),
    workedMs: sumNumber("workedMs"),
    waitedMs: sumNumber("waitedMs"),
    costMicroUsd: sumNumber("costMicroUsd"),
    pastForecast: sumNumber("pastForecast"),
  };
}

function listWeeksBefore(histories: Histories, { since, until }: Days): Days[] {
  const lengthMs = until - since;
  const thatFit = Math.round((DAYS_LOOKED_AT_BEFORE_WEEK * MS_PER_DAY) / lengthMs);
  const logBegan = histories
    .flat()
    .reduce<number>((first, { meta }) => Math.min(first, meta.occurredAt), until);
  return Array.from({ length: Math.min(MOST_WEEKS_BEFORE, thatFit) }, (_, index) => since - index * lengthMs)
    .filter((end) => end >= logBegan)
    .map((end) => ({
      since: InstantSchema.parse(Math.max(0, end - lengthMs)),
      until: InstantSchema.parse(end),
    }));
}

export function tabulateWeek(logs: Histories, days: Days): WeekTable {
  const histories = logs.map(leaveOutEventsBesideWork);
  const streams = listStreamsOfWeek(histories, days);
  return {
    days,
    streams: streams.map(({ whole }) => whole),
    sums: sumStreamsOfWeek(streams),
    weeksBefore: listWeeksBefore(histories, days).map((before) => ({
      days: before,
      sums: sumStreamsOfWeek(listStreamsOfWeek(histories, before)),
    })),
  };
}
