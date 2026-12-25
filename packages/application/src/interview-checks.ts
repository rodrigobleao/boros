import { clipTo, type ProblemOfAnswer, refusalOf } from "./ask-runtime.ts";
import {
  type FittedInterviewAnswer,
  type InterviewUnit,
  MAX_TOLD_NAME_CHARS,
  NO_ANSWER,
} from "./interview-fitting.ts";
import { fitNameOfStream } from "./text.ts";

export type InterviewAnswerToCheck = {
  readonly answer: FittedInterviewAnswer;
  readonly streams: readonly string[];
};

export type InterviewCheck =
  | { readonly kind: "passed"; readonly answer: FittedInterviewAnswer }
  | { readonly kind: "refused"; readonly why: string };

type UnitsOfAnswer = {
  readonly units: readonly InterviewUnit[];
  readonly streams: ReadonlySet<string>;
};

const NAMES_JOINED_BY = " and ";

function cutNameToTell(name: string): string {
  return clipTo(name, MAX_TOLD_NAME_CHARS);
}

function namesOfUnitsHolding(id: string, units: readonly InterviewUnit[]): string[] {
  return units.filter(({ holds }) => holds.includes(id)).map(({ name }) => cutNameToTell(name));
}

function findStatementsNotHeldOnce({ behaviour, units }: FittedInterviewAnswer): ProblemOfAnswer[] {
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

function findPointsHeldByNoUnit({ decided, units }: FittedInterviewAnswer): ProblemOfAnswer[] {
  return decided.flatMap(({ id }, index) => {
    if (namesOfUnitsHolding(id, units).length > 0) return [];
    return [{ path: ["decided", index], message: `the point ${id} is held by no unit` }];
  });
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

export function checkInterviewAnswer({ answer, streams }: InterviewAnswerToCheck): InterviewCheck {
  const ofAnswer = { units: answer.units, streams: new Set(streams) };
  const problems = [
    ...findStatementsNotHeldOnce(answer),
    ...findPointsHeldByNoUnit(answer),
    ...answer.units.flatMap((unit, index) => [
      ...findNamesThatCannotBeStreams(unit, index, ofAnswer),
      ...findEdgesToNothing(unit, index, ofAnswer),
    ]),
    ...findCyclesOfAfter(ofAnswer),
  ];
  if (problems.length > 0) return { kind: "refused", why: refusalOf(NO_ANSWER, { issues: problems }) };
  return { kind: "passed", answer };
}
