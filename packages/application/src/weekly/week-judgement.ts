import type { Instant, StreamId } from "@boros/kernel";
import { clipTo } from "../agent/ask-runtime.ts";
import {
  type Judgement,
  judgeWordsOfFinding,
  keepFindingsThatHold,
  type StreamsToldToReader,
} from "../improve/reading-findings.ts";
import {
  type FindingOfWeek,
  NUMBERS_OF_WEEK,
  type NumberOfWeek,
  type TrendOfWeek,
} from "../readings/week-reading.ts";
import { countWithNoun, oneLine, writeInstantAsDate } from "../shared/text.ts";
import {
  type FindingOfWeekAnswer,
  MAX_FINDINGS_OF_WEEK,
  MAX_TRENDS_OF_WEEK,
  type TrendAnswer,
  type WeekAnswer,
} from "./week-answer.ts";
import type { FindingOfDays } from "./week-days.ts";
import type { WeekTable } from "./week-table.ts";

const MAX_NUMBER_NAMED_CHARS = 60;
const SIGN_OF_RISE = 1;

const IS_MORE_BETTER: Readonly<Partial<Record<NumberOfWeek, boolean>>> = {
  merged: true,
  mergedAtFirstTry: true,
  parked: false,
  refusals: false,
  clashes: false,
  personActs: false,
  waitedMs: false,
  costMicroUsd: false,
  pastForecast: false,
};

export type ToldOfWeek = StreamsToldToReader & {
  readonly table: WeekTable;
  readonly foundByDays: readonly FindingOfDays[];
};

type JudgedWeek = {
  readonly findings: FindingOfWeek[];
  readonly unexplained: StreamId[];
  readonly trends: TrendOfWeek[];
  readonly problems: string[];
};

function hasEventAfter({ streams }: WeekTable, named: readonly StreamId[], instant: Instant): boolean {
  return streams.some(({ stream, lastEventAt }) => named.includes(stream) && lastEventAt > instant);
}

function isOneQuote(one: string, other: string): boolean {
  return oneLine(one).includes(oneLine(other)) || oneLine(other).includes(oneLine(one));
}

type ComingBack =
  | ({ readonly kind: "holds" } & Pick<FindingOfWeek, "knownFrom">)
  | { readonly kind: "dropped"; readonly why: string };

function judgeWhetherItCameBack(
  { quote, knownFrom }: FindingOfWeekAnswer,
  streams: readonly StreamId[],
  { table, foundByDays }: ToldOfWeek,
): ComingBack {
  if (knownFrom === undefined) {
    const isTold = foundByDays.some(({ finding }) => isOneQuote(finding.quote, quote));
    if (!isTold) return { kind: "holds" };
    return { kind: "dropped", why: "a daily reading told it, and it does not say that it came back" };
  }
  const told = foundByDays.find(({ toldAt }) => writeInstantAsDate(toldAt) === knownFrom.trim());
  if (told === undefined) {
    return { kind: "dropped", why: "no daily reading of the week that found something ended when it says" };
  }
  if (!hasEventAfter(table, streams, told.toldAt)) {
    return { kind: "dropped", why: "nothing happened in its streams after the daily reading that told it" };
  }
  return { kind: "holds", knownFrom: told.toldAt };
}

function judgeFindingOfWeek(answer: FindingOfWeekAnswer, told: ToldOfWeek): Judgement<FindingOfWeek> {
  const streams = told.lately.filter((stream) => answer.streams.includes(stream));
  if (streams.length === 0) return { kind: "dropped", why: "it names no stream of the table" };
  const comingBack = judgeWhetherItCameBack(answer, streams, told);
  if (comingBack.kind !== "holds") return comingBack;
  const { kind: _holds, ...cameBack } = comingBack;
  const calledInRefusal = "a stream that it names and whose history was given";
  const judgement = judgeWordsOfFinding(answer, { streams, calledInRefusal }, told);
  if (judgement.kind === "dropped") return judgement;
  const { question } = answer;
  const asks = question === undefined ? {} : { question };
  return { kind: "holds", finding: { ...judgement.finding, ...cameBack, ...asks } };
}

function findTrendInTable({ number, went, was, is }: TrendAnswer, table: WeekTable): TrendOfWeek | undefined {
  const name = NUMBERS_OF_WEEK.find((each) => each === number);
  if (name === undefined || is === was || is !== table.sums[name]) return undefined;
  const before = table.weeksBefore.find(({ sums }) => sums[name] === was);
  return before && { number: name, went, was, wasUntil: before.days.until, is };
}

function isWayOfNumbers({ number, went, was, is }: TrendOfWeek): boolean {
  const isMoreBetter = IS_MORE_BETTER[number];
  if (isMoreBetter === undefined) return true;
  const hasRisen = Math.sign(is - was) === SIGN_OF_RISE;
  return (went === "better") === (hasRisen === isMoreBetter);
}

function judgeTrends(
  answers: readonly TrendAnswer[],
  table: WeekTable,
): Pick<JudgedWeek, "trends" | "problems"> {
  const trends: TrendOfWeek[] = [];
  const problems: string[] = [];
  for (const answer of answers) {
    const trend = findTrendInTable(answer, table);
    const named = JSON.stringify(clipTo(oneLine(answer.number), MAX_NUMBER_NAMED_CHARS));
    if (trend === undefined)
      problems.push(
        `The trend of ${named} was dropped: the sums do not say that it was ${answer.was} and is ${answer.is}.`,
      );
    else if (isWayOfNumbers(trend)) trends.push(trend);
    else
      problems.push(
        `The trend of ${named} was dropped: from ${answer.was} to ${answer.is} it did not get ${answer.went}.`,
      );
  }
  const leftOut = trends.splice(MAX_TRENDS_OF_WEEK).length;
  if (leftOut > 0)
    problems.push(
      `${countWithNoun(leftOut, "more trend")} left out: a reading keeps ${MAX_TRENDS_OF_WEEK} at most.`,
    );
  return { trends, problems };
}

export function judgeWeekAnswer(answer: WeekAnswer, told: ToldOfWeek): JudgedWeek {
  const judged = keepFindingsThatHold(
    answer.findings,
    (finding) => judgeFindingOfWeek(finding, told),
    MAX_FINDINGS_OF_WEEK,
  );
  const { trends, problems } = judgeTrends(answer.trends, told.table);
  const given = told.histories.map(({ stream }) => stream);
  return {
    findings: judged.findings,
    unexplained: given.filter((stream) => answer.unexplained.includes(stream)),
    trends,
    problems: [...judged.problems, ...problems],
  };
}
