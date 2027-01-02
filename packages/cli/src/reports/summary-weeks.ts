import {
  countWithNoun,
  durationShown,
  type NumberOfWeek,
  type ScheduledCheck,
  type WeekShown,
} from "@boros/application";
import { costShown } from "../shared/format.ts";
import { listLinesOfFinding } from "./summary-readings.ts";
import { cutVisibleTextToLine } from "./summary-signals.ts";

type WeekThatWasRead = Extract<WeekShown, { readonly kind: "read" }>;
type TrendShown = WeekThatWasRead["trends"][number];
type FindingShown = WeekThatWasRead["findings"][number];
type ResearchShown = NonNullable<FindingShown["research"]>;
type StreamShown = WeekThatWasRead["wentWorst"][number];

const DECIMALS_OF_RATIO = 2;

const NUMBER_IN_WORDS: Readonly<Record<NumberOfWeek, string>> = {
  streams: "streams in which something happened",
  merged: "streams that reached the trunk",
  mergedAtFirstTry: "streams that reached the trunk at the first try",
  parked: "streams parked",
  sessions: "sessions",
  attempts: "attempts",
  refusals: "refusals by gates",
  reviews: "reviews",
  clashes: "clashes with the trunk",
  personActs: "times a person acted",
  workedMs: "time worked",
  waitedMs: "time waited",
  costMicroUsd: "cost",
  pastForecast: "streams past their forecast",
};

const WHY_NOT_RUN_IN_WORDS: Readonly<
  Record<Extract<ScheduledCheck, { readonly kind: "did_not_run" }>["why"], string>
> = {
  no_machine: "no machine was given",
  cancelled: "it was cancelled",
};

const showInstant = (instant: number): string => new Date(instant).toISOString();

function showNumberOfWeek(number: NumberOfWeek, value: number): string {
  switch (number) {
    case "workedMs":
    case "waitedMs":
      return durationShown(value);
    case "costMicroUsd":
      return costShown(value);
    default:
      return `${value}`;
  }
}

function describeTrend({ number, went, was, wasUntil, is }: TrendShown): string {
  const before = `${showNumberOfWeek(number, was)} in the week to ${showInstant(wasUntil)}`;
  return `  - ${went}, ${NUMBER_IN_WORDS[number]}: ${showNumberOfWeek(number, is)}, from ${before}`;
}

function listWhatPagesSay(research: ResearchShown): string[] {
  switch (research.kind) {
    case "not_yet":
      return ["not looked up yet"];
    case "failed":
      return [`not looked up: ${cutVisibleTextToLine(research.why)}`];
    case "answered":
      if (research.pagesSay.length === 0) return ["no page that was read answers it"];
      return research.pagesSay.flatMap(({ claim, quote, address }) => [
        `a page says, which proves nothing of this project: ${cutVisibleTextToLine(claim)}`,
        `  in its words: ${cutVisibleTextToLine(quote)}`,
        `  at ${cutVisibleTextToLine(address)}`,
      ]);
  }
}

function listLinesOfFindingOfWeek(finding: FindingShown): string[] {
  const { knownFrom, question, research } = finding;
  const cameBack = `came back after the daily reading of ${showInstant(knownFrom ?? 0)} told it`;
  const asked = question === undefined ? [] : [`how others solve it: ${cutVisibleTextToLine(question)}`];
  const pages = research === undefined ? [] : listWhatPagesSay(research).map((line) => `  ${line}`);
  const more = [...(knownFrom === undefined ? [] : [cameBack]), ...asked, ...pages];
  return [...listLinesOfFinding(finding), ...more.map((line) => `    ${line}`)];
}

function describeStreamOpened({ stream, timesTheMiddle, personActs }: StreamShown, went: string): string {
  const middle = `${timesTheMiddle.toFixed(DECIMALS_OF_RATIO)} times the middle of the streams of as many steps`;
  return `  - read closely, ${stream}: ${went}, at ${middle}, and a person acted ${countWithNoun(personActs, "time")}`;
}

function describeCheck(check: ScheduledCheck): string {
  const name = cutVisibleTextToLine(check.name);
  switch (check.kind) {
    case "passed":
      return `  - check ${name}: passed`;
    case "refused":
      return `  - check ${name}: refused`;
    case "did_not_run":
      return `  - check ${name}: did not run, ${WHY_NOT_RUN_IN_WORDS[check.why]}`;
    case "not_ended":
      return `  - check ${name}: has not ended`;
    case "not_found":
      return `  - check ${name}: was not found in the week`;
  }
}

function listLinesOfChecks({ checks }: WeekShown): string[] {
  if (checks === undefined) return [];
  if (checks.kind === "told") return checks.each.map(describeCheck);
  return [`  - checks of the week: the forge did not answer, ${cutVisibleTextToLine(checks.why)}`];
}

function listLinesOfWeek(week: WeekShown): string[] {
  const days = `${showInstant(week.since)} to ${showInstant(week.until)}`;
  if (week.kind === "quiet") {
    return [`${days}  nothing happened in any stream: no agent was asked`, ...listLinesOfChecks(week)];
  }
  const { streams, findings, trends, wentWorst, wentWell, unexplained } = week;
  return [
    `${days}  ${countWithNoun(streams, "stream")}, ${countWithNoun(findings.length, "finding")}`,
    ...trends.map(describeTrend),
    ...findings.flatMap(listLinesOfFindingOfWeek),
    ...wentWorst.map((stream) => describeStreamOpened(stream, "went worst")),
    ...wentWell.map((stream) => describeStreamOpened(stream, "went well")),
    ...unexplained.map((stream) => `  - not explained: the course of ${stream}`),
    ...listLinesOfChecks(week),
  ];
}

export function listLinesOfWeeks(weeks: readonly WeekShown[]): string[] {
  return weeks.flatMap(listLinesOfWeek);
}
