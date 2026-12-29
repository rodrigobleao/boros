import { clipTo, type ProblemOfAnswer, refusalOf } from "../agent/ask-runtime.ts";
import { findWorkNotCoveredByUnits } from "./interview-checks.ts";
import {
  type FittedInterviewAnswer,
  findIntentOverItsLength,
  type InterviewImprovement,
  type InterviewStatement,
  MAX_TOLD_NAME_CHARS,
} from "./interview-fitting.ts";
import { findUnitThatTakesImprovement } from "./interview-improvements.ts";

export type InterviewAnswerOnceTaken = Omit<FittedInterviewAnswer, "improvements">;

export type ImprovementsTaken =
  | { readonly kind: "taken"; readonly answer: InterviewAnswerOnceTaken }
  | { readonly kind: "refused"; readonly why: string };

type WorkOfAnswer = Pick<FittedInterviewAnswer, "behaviour" | "units">;

const NOT_TAKEN = "The improvements were not taken.";

function nameStatementsOfImprovement({ id, statements }: InterviewImprovement): InterviewStatement[] {
  return statements.map((statement, index) => ({ id: `${id}.${index + 1}`, statement }));
}

function putImprovementInItsPlace(
  { behaviour, units }: WorkOfAnswer,
  improvement: InterviewImprovement,
): WorkOfAnswer {
  const taker = findUnitThatTakesImprovement(improvement, units);
  const added = nameStatementsOfImprovement(improvement);
  const isReplaced = (id: string) => improvement.replaces.includes(id);
  const place = behaviour.find(({ id }) => isReplaced(id) && taker?.holds.includes(id));
  const statements = behaviour.flatMap((statement) => {
    if (statement === place) return added;
    return isReplaced(statement.id) ? [] : [statement];
  });
  return {
    behaviour: place === undefined ? [...statements, ...added] : statements,
    units: units.map((unit) => {
      const kept = unit.holds.filter((id) => !isReplaced(id));
      return { ...unit, holds: unit === taker ? [...kept, ...added.map(({ id }) => id)] : kept };
    }),
  };
}

function findImprovementsThatAreNotThere(
  ids: readonly string[],
  improvements: readonly InterviewImprovement[],
): ProblemOfAnswer[] {
  const known = new Set(improvements.map(({ id }) => id));
  return ids
    .filter((id) => !known.has(id))
    .map((id) => ({
      path: ["improvements"],
      message: `no improvement has the id ${clipTo(id, MAX_TOLD_NAME_CHARS)}`,
    }));
}

export function takeImprovements(
  { improvements, ...asked }: FittedInterviewAnswer,
  ids: readonly string[],
): ImprovementsTaken {
  const taken = improvements.filter(({ id }) => ids.includes(id));
  const answer = { ...asked, ...taken.reduce(putImprovementInItsPlace, asked) };
  const problems = [
    ...findImprovementsThatAreNotThere(ids, improvements),
    ...findWorkNotCoveredByUnits(answer),
    ...answer.units.flatMap((unit, index) => findIntentOverItsLength(unit, index, answer)),
  ];
  if (problems.length > 0) return { kind: "refused", why: refusalOf(NOT_TAKEN, { issues: problems }) };
  return { kind: "taken", answer };
}
