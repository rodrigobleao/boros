import { clipTo, type ProblemOfAnswer, refusalOf } from "../agent/ask-runtime.ts";
import type { Fetch } from "../agent/run-fetches.ts";
import { fitNameOfStream, MIN_QUOTE_CHARS, oneLine } from "../shared/text.ts";
import type { InterviewPageSource, InterviewSource } from "./interview-answer.ts";
import {
  type FittedInterviewAnswer,
  type InterviewUnit,
  MAX_TOLD_NAME_CHARS,
  NO_ANSWER,
} from "./interview-fitting.ts";
import { findProblemsOfImprovement } from "./interview-improvements.ts";

type TextsByPath = ReadonlyMap<string, string | undefined>;

export type InterviewAnswerToCheck = {
  readonly answer: FittedInterviewAnswer;
  readonly streams: readonly string[];
  readonly files: TextsByPath;
  readonly fetches?: readonly Fetch[];
};

export type InterviewCheck =
  | {
      readonly kind: "passed";
      readonly answer: FittedInterviewAnswer;
      readonly pointsWithSourceNotFound: readonly string[];
      readonly improvementsWithSourceNotFound: readonly string[];
      readonly marketEntriesNotFound: number;
      readonly unitsWithManyPoints: readonly string[];
    }
  | { readonly kind: "refused"; readonly why: string };

type UnitsOfAnswer = {
  readonly units: readonly InterviewUnit[];
  readonly streams: ReadonlySet<string>;
};

type WorkOfAnswer = Pick<FittedInterviewAnswer, "behaviour" | "decided" | "units">;

type SourceInProject = Extract<InterviewSource, { readonly kind: "code" | "rule" }>;

type EntryWithSource = { readonly id: string; readonly source: InterviewSource };

type WhatSourcesRestOn = { readonly files: TextsByPath; readonly fetches: readonly Fetch[] };

const NAMES_JOINED_BY = " and ";
const LINE_END = "\n";

// why: no plan that took this many things for granted was approved at first review, and eight plans are too few to refuse on; held by "marks a unit of seven points and not one of six, and refuses neither"
export const MIN_POINTS_TO_MARK_UNIT = 7;

function cutNameToTell(name: string): string {
  return clipTo(name, MAX_TOLD_NAME_CHARS);
}

function namesOfUnitsHolding(id: string, units: readonly InterviewUnit[]): string[] {
  return units.filter(({ holds }) => holds.includes(id)).map(({ name }) => cutNameToTell(name));
}

function findStatementsNotHeldOnce({ behaviour, units }: WorkOfAnswer): ProblemOfAnswer[] {
  return behaviour.flatMap(({ id }, index) => {
    const holders = namesOfUnitsHolding(id, units);
    if (holders.length === 1) return [];
    const path = ["behaviour", index];
    if (holders.length === 0) return [{ path, message: `the statement ${id} is held by no unit` }];
    const by = holders.join(NAMES_JOINED_BY);
    return [
      { path, message: `the statement ${id} is held by ${by}, and a statement is held by one unit alone` },
    ];
  });
}

function findPointsHeldByNoUnit({ decided, units }: WorkOfAnswer): ProblemOfAnswer[] {
  return decided.flatMap(({ id }, index) => {
    if (namesOfUnitsHolding(id, units).length > 0) return [];
    return [{ path: ["decided", index], message: `the point ${id} is held by no unit` }];
  });
}

export function findWorkNotCoveredByUnits(work: WorkOfAnswer): ProblemOfAnswer[] {
  return [...findStatementsNotHeldOnce(work), ...findPointsHeldByNoUnit(work)];
}

function findNamesThatCannotBeStreams(
  unit: InterviewUnit,
  index: number,
  { units, streams }: UnitsOfAnswer,
): ProblemOfAnswer[] {
  const told = cutNameToTell(unit.name);
  const path = ["units", index, "name"];
  const fitted = fitNameOfStream(unit.name);
  if (fitted === "")
    return [{ path, message: `the name of the unit ${told} has no letter from a to z and no digit` }];
  const becomes = `the unit ${told} becomes the stream ${cutNameToTell(fitted)}`;
  const taken = streams.has(fitted)
    ? [{ path, message: `${becomes}, and the project has a stream of that name` }]
    : [];
  const earlier = units.slice(0, index).find(({ name }) => fitNameOfStream(name) === fitted);
  if (earlier === undefined) return taken;
  return [...taken, { path, message: `${becomes}, as the unit ${cutNameToTell(earlier.name)} does` }];
}

function findEdgesToNothing(
  unit: InterviewUnit,
  index: number,
  { units, streams }: UnitsOfAnswer,
): ProblemOfAnswer[] {
  const names = new Set(units.map(({ name }) => fitNameOfStream(name)));
  return unit.after.flatMap((entry, place) => {
    if (streams.has(entry) || names.has(fitNameOfStream(entry))) return [];
    const message = `the unit ${cutNameToTell(unit.name)} comes after ${cutNameToTell(entry)}, and no unit of the answer or stream of the project has that name`;
    return [{ path: ["units", index, "after", place], message }];
  });
}

function findUnitsBefore(unit: InterviewUnit, { units, streams }: UnitsOfAnswer): InterviewUnit[] {
  const named = unit.after.filter((entry) => !streams.has(entry)).map(fitNameOfStream);
  return units.filter(({ name }) => named.includes(fitNameOfStream(name)));
}

function findUnitsReachedBefore(start: InterviewUnit, ofAnswer: UnitsOfAnswer): Set<InterviewUnit> {
  const reached = new Set<InterviewUnit>();
  const toVisit = findUnitsBefore(start, ofAnswer);
  for (let next = toVisit.pop(); next !== undefined; next = toVisit.pop()) {
    if (!reached.has(next)) {
      reached.add(next);
      toVisit.push(...findUnitsBefore(next, ofAnswer));
    }
  }
  return reached;
}

function findCyclesOfAfter(ofAnswer: UnitsOfAnswer): ProblemOfAnswer[] {
  const { units } = ofAnswer;
  return units.flatMap((unit, index) => {
    const reached = findUnitsReachedBefore(unit, ofAnswer);
    const cycle = units.filter(
      (other) => reached.has(other) && findUnitsReachedBefore(other, ofAnswer).has(unit),
    );
    if (cycle[0] !== unit) return [];
    const told = cycle.map(({ name }) => cutNameToTell(name));
    const message =
      cycle.length === 1
        ? `the unit ${told.join(NAMES_JOINED_BY)} comes after itself`
        : `the units ${told.join(NAMES_JOINED_BY)} come after one another`;
    return [{ path: ["units", index, "after"], message }];
  });
}

function countCharsThatAreNotSpace(text: string): number {
  return (text.match(/\S/g) ?? []).length;
}

function findLineOfSource({ path, quote }: SourceInProject, files: TextsByPath): number | undefined {
  const text = files.get(path);
  if (text === undefined || quote.length < MIN_QUOTE_CHARS) return undefined;
  const joined = oneLine(text);
  const start = joined.indexOf(quote);
  if (start === -1) return undefined;
  const charsBefore = countCharsThatAreNotSpace(joined.slice(0, start));
  let charsRead = 0;
  const index = text.split(LINE_END).findIndex((line) => {
    charsRead += countCharsThatAreNotSpace(line);
    return charsRead > charsBefore;
  });
  return index + 1;
}

function isQuoteInAnsweredFetch({ address, quote }: InterviewPageSource, fetches: readonly Fetch[]): boolean {
  if (quote.length < MIN_QUOTE_CHARS) return false;
  return fetches.some(
    (fetch) =>
      fetch.status === "answered" && fetch.address === address && oneLine(fetch.text).includes(quote),
  );
}

function findSourceInFilesOrFetches(
  source: InterviewSource,
  { files, fetches }: WhatSourcesRestOn,
): InterviewSource | undefined {
  switch (source.kind) {
    case "judgment":
      return source;
    case "code":
    case "rule": {
      const line = findLineOfSource(source, files);
      return line === undefined ? undefined : { ...source, line };
    }
    case "page":
      return isQuoteInAnsweredFetch(source, fetches) ? source : undefined;
  }
}

function turnSourcesNotFoundIntoJudgments<Entry extends EntryWithSource>(
  entries: readonly Entry[],
  whatSourcesRestOn: WhatSourcesRestOn,
) {
  const idsWithSourceNotFound: string[] = [];
  const entriesWithRealSource = entries.map((entry): Entry => {
    const found = findSourceInFilesOrFetches(entry.source, whatSourcesRestOn);
    if (found !== undefined) return { ...entry, source: found };
    idsWithSourceNotFound.push(entry.id);
    return { ...entry, source: { kind: "judgment" } };
  });
  return { entriesWithRealSource, idsWithSourceNotFound };
}

function namesOfUnitsWithManyPoints({ decided, units }: FittedInterviewAnswer): string[] {
  return units
    .filter(({ holds }) => decided.filter(({ id }) => holds.includes(id)).length >= MIN_POINTS_TO_MARK_UNIT)
    .map(({ name }) => name);
}

export function checkInterviewAnswer({
  answer,
  streams,
  files,
  fetches = [],
}: InterviewAnswerToCheck): InterviewCheck {
  const ofAnswer = { units: answer.units, streams: new Set(streams) };
  const problems = [
    ...findWorkNotCoveredByUnits(answer),
    ...answer.improvements.flatMap((improvement, index) =>
      findProblemsOfImprovement(improvement, index, answer),
    ),
    ...answer.units.flatMap((unit, index) => [
      ...findNamesThatCannotBeStreams(unit, index, ofAnswer),
      ...findEdgesToNothing(unit, index, ofAnswer),
    ]),
    ...findCyclesOfAfter(ofAnswer),
  ];
  if (problems.length > 0) return { kind: "refused", why: refusalOf(NO_ANSWER, { issues: problems }) };
  const whatSourcesRestOn = { files, fetches };
  const points = turnSourcesNotFoundIntoJudgments(answer.decided, whatSourcesRestOn);
  const improvements = turnSourcesNotFoundIntoJudgments(answer.improvements, whatSourcesRestOn);
  const market = answer.market.filter(({ source }) => isQuoteInAnsweredFetch(source, fetches));
  return {
    kind: "passed",
    answer: {
      ...answer,
      decided: points.entriesWithRealSource,
      improvements: improvements.entriesWithRealSource,
      market,
    },
    pointsWithSourceNotFound: points.idsWithSourceNotFound,
    improvementsWithSourceNotFound: improvements.idsWithSourceNotFound,
    marketEntriesNotFound: answer.market.length - market.length,
    unitsWithManyPoints: namesOfUnitsWithManyPoints(answer),
  };
}
