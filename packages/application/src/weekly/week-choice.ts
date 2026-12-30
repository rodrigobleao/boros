import { medianOf } from "../shared/median.ts";
import type { StreamOfWeek } from "./stream-of-week.ts";
import { sumOfEach } from "./week-table.ts";

export const MOST_STREAMS_THAT_WENT_WORST = 5;
export const MOST_STREAMS_THAT_WENT_WELL = 2;

const AT_THE_MIDDLE = 1;

export type StreamCompared = StreamOfWeek & { readonly timesTheMiddle: number };

export type StreamsChosen = {
  readonly wentWorst: readonly StreamCompared[];
  readonly wentWell: readonly StreamCompared[];
  readonly others: readonly StreamCompared[];
};

type OrderOfStreams = (one: StreamCompared, other: StreamCompared) => number;

const timeTakenBy = ({ workedMs, waitedMs }: StreamOfWeek): number => workedMs + sumOfEach(waitedMs);

function divideByMiddle(value: number, values: readonly number[]): number {
  const middle = medianOf(values);
  return middle ? value / middle : AT_THE_MIDDLE;
}

export function compareStreamsOfAsManySteps(streams: readonly StreamOfWeek[]): StreamCompared[] {
  return streams.map((stream) => {
    const alike = streams.filter(({ steps }) => steps === stream.steps);
    const cost = divideByMiddle(
      stream.costMicroUsd,
      alike.map(({ costMicroUsd }) => costMicroUsd),
    );
    const time = divideByMiddle(timeTakenBy(stream), alike.map(timeTakenBy));
    return { ...stream, timesTheMiddle: Math.max(cost, time) };
  });
}

const howBadlyItWent = ({ timesTheMiddle, personActs }: StreamCompared): number =>
  timesTheMiddle + personActs;

function howFarFromMiddle({ timesTheMiddle, personActs }: StreamCompared): number {
  return Math.max(timesTheMiddle, AT_THE_MIDDLE / timesTheMiddle) + personActs;
}

const byName: OrderOfStreams = (one, other) => one.stream.localeCompare(other.stream);

const worstFirst: OrderOfStreams = (one, other) =>
  howBadlyItWent(other) - howBadlyItWent(one) || other.costMicroUsd - one.costMicroUsd || byName(one, other);

const bestFirst: OrderOfStreams = (one, other) =>
  one.timesTheMiddle - other.timesTheMiddle || one.costMicroUsd - other.costMicroUsd || byName(one, other);

const farthestFromMiddleFirst: OrderOfStreams = (one, other) =>
  howFarFromMiddle(other) - howFarFromMiddle(one) || byName(one, other);

export function chooseStreamsOfWeek(streams: readonly StreamOfWeek[]): StreamsChosen {
  const compared = compareStreamsOfAsManySteps(streams);
  const wentWell = compared
    .filter(({ isMergedAtFirstTry, isChangeEmpty }) => isMergedAtFirstTry && !isChangeEmpty)
    .sort(bestFirst)
    .slice(0, MOST_STREAMS_THAT_WENT_WELL);
  const rest = compared.filter((stream) => !wentWell.includes(stream)).sort(worstFirst);
  return {
    wentWorst: rest.slice(0, MOST_STREAMS_THAT_WENT_WORST),
    wentWell,
    others: rest.slice(MOST_STREAMS_THAT_WENT_WORST).sort(farthestFromMiddleFirst),
  };
}
