import type { StreamsTold } from "../rounds/streams-told.ts";
import { countWithNoun, keepFirstTextsThatFit, oneLine, writeInstantAsDate } from "../shared/text.ts";
import type { StreamCompared, StreamsChosen } from "./week-choice.ts";
import { sumOfEach, type WeekSummed, type WeekTable } from "./week-table.ts";

export const MAX_TABLE_OF_WEEK_CHARS = 36_000;
const DECIMALS_OF_RATIO = 2;

const NONE = "none";
const BETWEEN_CELLS = " | ";

const HOW_TO_READ_SUMS = `The sums of the week that you read, and of the weeks before it that the log holds, each as long as it. A stream counts in each week in which something happened in it. merged, mergedAtFirstTry, sessions, attempts, refusals, reviews, clashes, personActs, workedMs, waitedMs and costMicroUsd count what happened in that week alone; parked and pastForecast count the streams that were parked, or had cost more than their forecast, when it ended:`;

const HOW_TO_READ_STREAMS = `The streams in which something happened in the week, a line each, with what each did from its opening to the end of the week. "a person acted" counts the times that someone took it up again, let it into the trunk or stopped it. "times the middle" is the larger of its cost and its time, each over the middle one of the streams of as many steps:`;

const HEADINGS = [
  "stream",
  "where it stands",
  "steps",
  "tier",
  "worked ms",
  "waited ms, for what",
  "sessions",
  "attempts",
  "refusals by gate",
  "reviews",
  "clashes with the trunk",
  "a person acted",
  "cost",
  "forecast",
  "characters of the request",
  "times the middle",
];

function writeCounts(counts: Readonly<Record<string, number>>): string {
  const each = Object.entries(counts).map(([name, count]) => `${oneLine(name)} ${count}`);
  return each.length === 0 ? NONE : each.join(", ");
}

function writeTotalAndCounts(counts: Readonly<Record<string, number>>): string {
  const total = sumOfEach(counts);
  return total === 0 ? NONE : `${total}: ${writeCounts(counts)}`;
}

function writeLineOfStream(stream: StreamCompared): string {
  const cost = stream.isWholeCostKnown ? `${stream.costMicroUsd}` : `at least ${stream.costMicroUsd}`;
  return [
    stream.stream,
    stream.whereItStands,
    stream.steps,
    stream.tier ?? NONE,
    stream.workedMs,
    writeTotalAndCounts(stream.waitedMs),
    stream.sessions,
    stream.attempts,
    writeCounts(stream.refusals),
    stream.reviews,
    stream.clashes,
    stream.personActs,
    cost,
    stream.forecastMicroUsd ?? NONE,
    stream.requestChars,
    stream.timesTheMiddle.toFixed(DECIMALS_OF_RATIO),
  ].join(BETWEEN_CELLS);
}

function writeSumsOfWeek({ days, sums }: WeekSummed): string {
  return `From ${writeInstantAsDate(days.since)} to ${writeInstantAsDate(days.until)}: ${JSON.stringify(sums)}`;
}

export function tellStreamsOfWeek({ wentWorst, wentWell, others }: StreamsChosen): StreamsTold {
  const streams = [...wentWorst, ...wentWell, ...others];
  const lines = streams.map(writeLineOfStream);
  const fitting = keepFirstTextsThatFit(lines, "\n", MAX_TABLE_OF_WEEK_CHARS);
  const leftOut = lines.length - fitting.length;
  const nearest = `${countWithNoun(leftOut, "more stream")} left out, the nearest to the middle, for these to fit.`;
  return {
    streams: streams.slice(0, fitting.length).map(({ stream }) => stream),
    text: [
      HOW_TO_READ_STREAMS,
      HEADINGS.join(BETWEEN_CELLS),
      ...fitting,
      ...(leftOut === 0 ? [] : [nearest]),
    ].join("\n"),
  };
}

export function describeSumsOfWeeks({ days, sums, weeksBefore }: WeekTable): string {
  return [HOW_TO_READ_SUMS, ...[{ days, sums }, ...weeksBefore].map(writeSumsOfWeek)].join("\n");
}
