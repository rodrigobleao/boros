import { clipTo, type ProblemOfAnswer } from "../agent/ask-runtime.ts";
import { fitNameOfStream } from "../shared/text.ts";
import {
  type FittedInterviewAnswer,
  type InterviewImprovement,
  type InterviewUnit,
  MAX_TOLD_NAME_CHARS,
} from "./interview-fitting.ts";

type AnswerOfImprovement = Pick<FittedInterviewAnswer, "behaviour" | "improvements" | "units">;

function findUnitNamedByImprovement(
  { unit }: InterviewImprovement,
  units: readonly InterviewUnit[],
): InterviewUnit | undefined {
  if (unit === undefined) return undefined;
  const fitted = fitNameOfStream(unit);
  return units.find(({ name }) => fitNameOfStream(name) === fitted);
}

export function findUnitThatTakesImprovement(
  improvement: InterviewImprovement,
  units: readonly InterviewUnit[],
): InterviewUnit | undefined {
  const { replaces } = improvement;
  if (replaces.length === 0) return findUnitNamedByImprovement(improvement, units);
  return units.find(({ holds }) => holds.some((id) => replaces.includes(id)));
}

function findReplacedStatementsNotThere(
  { id, replaces }: InterviewImprovement,
  index: number,
  { behaviour }: AnswerOfImprovement,
): ProblemOfAnswer[] {
  const known = new Set(behaviour.map((statement) => statement.id));
  return replaces
    .filter((replaced) => !known.has(replaced))
    .map((replaced) => ({
      path: ["improvements", index, "replaces"],
      message: `the improvement ${id} replaces ${clipTo(replaced, MAX_TOLD_NAME_CHARS)}, and no statement has that id`,
    }));
}

function findStatementsReplacedTwice(
  { id, replaces }: InterviewImprovement,
  index: number,
  { improvements }: AnswerOfImprovement,
): ProblemOfAnswer[] {
  return replaces.flatMap((replaced) => {
    const earlier = improvements.slice(0, index).find((other) => other.replaces.includes(replaced));
    if (earlier === undefined) return [];
    const told = clipTo(replaced, MAX_TOLD_NAME_CHARS);
    const message = `the improvement ${id} replaces ${told}, as the improvement ${earlier.id} does`;
    return [{ path: ["improvements", index, "replaces"], message }];
  });
}

function findUnitOfImprovementNotThere(
  improvement: InterviewImprovement,
  index: number,
  { units }: AnswerOfImprovement,
): ProblemOfAnswer[] {
  const { id, replaces, unit } = improvement;
  const path = ["improvements", index, "unit"];
  if (unit === undefined) {
    if (replaces.length > 0) return [];
    return [{ path, message: `the improvement ${id} replaces no statement and names no unit` }];
  }
  if (findUnitNamedByImprovement(improvement, units) !== undefined) return [];
  const told = clipTo(unit, MAX_TOLD_NAME_CHARS);
  return [
    {
      path,
      message: `the improvement ${id} names the unit ${told}, and no unit of the answer has that name`,
    },
  ];
}

export function findProblemsOfImprovement(
  improvement: InterviewImprovement,
  index: number,
  answer: AnswerOfImprovement,
): ProblemOfAnswer[] {
  return [
    ...findReplacedStatementsNotThere(improvement, index, answer),
    ...findStatementsReplacedTwice(improvement, index, answer),
    ...findUnitOfImprovementNotThere(improvement, index, answer),
  ];
}
