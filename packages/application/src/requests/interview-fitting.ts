import { MAX_OWN_REQUEST_CHARS } from "@boros/kernel";
import { clipTo, type ProblemOfAnswer, refusalOf } from "../agent/ask-runtime.ts";
import {
  COSTS_OF_CHANGE_AS_SHOWN,
  type InterviewAnswer,
  InterviewAnswerSchema,
  MAX_EXAMINED_SENTENCE_CHARS,
  MAX_EXAMINED_SENTENCES,
  MAX_IMPROVEMENTS,
  MAX_MARKET_ENTRIES,
  MAX_OUT_SENTENCE_CHARS,
  MAX_OUT_SENTENCES,
  MAX_POINTS,
  MAX_SAID_SENTENCE_CHARS,
  MAX_SAID_SENTENCES,
  MAX_STAGES,
  MAX_STATEMENT_CHARS,
  MAX_STATEMENTS,
  MAX_STATEMENTS_OF_IMPROVEMENT,
  MAX_UNDERSTOOD_CHARS,
  MAX_UNIT_WHY_CHARS,
  MAX_UNITS,
  MAX_UNSETTLED,
  MAX_UNSETTLED_TAKEN_CHARS,
  MAX_UNSETTLED_WHAT_CHARS,
  MAX_UNSETTLED_WHY_CHARS,
  STATEMENT_ID_LETTER,
} from "./interview-answer.ts";
import {
  type FitText,
  fitImprovement,
  fitMarketEntry,
  fitPoint,
  fitStage,
  idByPlace,
} from "./interview-entries.ts";

export type InterviewStatement = { readonly id: string; readonly statement: string };

export type InterviewPoint = Readonly<InterviewAnswer["decided"][number]> & { readonly id: string };

export type InterviewImprovement = Readonly<InterviewAnswer["improvements"][number]> & {
  readonly id: string;
};

export type InterviewMarketEntry = Readonly<InterviewAnswer["market"][number]> & { readonly id: string };

export type InterviewStage = Readonly<InterviewAnswer["stages"][number]> & { readonly id: string };

export type InterviewUnit = Readonly<InterviewAnswer["units"][number]>;

export type FittedInterviewAnswer = {
  readonly asks: InterviewAnswer["asks"];
  readonly understood: string;
  readonly said: readonly string[];
  readonly behaviour: readonly InterviewStatement[];
  readonly decided: readonly InterviewPoint[];
  readonly improvements: readonly InterviewImprovement[];
  readonly examined: readonly string[];
  readonly market: readonly InterviewMarketEntry[];
  readonly out: readonly string[];
  readonly stages: readonly InterviewStage[];
  readonly units: readonly InterviewUnit[];
  readonly unsettled: readonly Readonly<InterviewAnswer["unsettled"][number]>[];
  readonly cutFields: readonly string[];
};

export type InterviewReading =
  | { readonly kind: "fitted"; readonly answer: FittedInterviewAnswer }
  | { readonly kind: "refused"; readonly why: string };

export const NO_ANSWER = "The interview ended without the answer that was asked.";

export const MAX_TOLD_NAME_CHARS = 30;

const LINE_END = "\n";

export function orderPointsByCostOfChange(points: readonly InterviewPoint[]): InterviewPoint[] {
  return COSTS_OF_CHANGE_AS_SHOWN.flatMap((cost) => points.filter((point) => point.change === cost));
}

export function buildIntentOfUnit(
  unit: Pick<InterviewUnit, "why" | "holds">,
  answer: Pick<FittedInterviewAnswer, "behaviour" | "decided">,
): string {
  const statements = answer.behaviour.filter(({ id }) => unit.holds.includes(id));
  const points = answer.decided.filter(({ id }) => unit.holds.includes(id));
  return [
    unit.why,
    ...statements.map(({ statement }) => statement),
    ...points.map(({ taken }) => taken),
  ].join(LINE_END);
}

function fitTextsAndSentences(answer: InterviewAnswer): FittedInterviewAnswer {
  const cutFields: string[] = [];
  const fitText: FitText = (field, text, maxChars, cutText = clipTo) => {
    if (text.length > maxChars) cutFields.push(field);
    return cutText(text, maxChars);
  };
  const keepFirstEntries = <Entry>(field: string, entries: readonly Entry[], maxCount: number) => {
    if (entries.length > maxCount) cutFields.push(field);
    return entries.slice(0, maxCount);
  };
  const fitSentences = (field: string, sentences: string[], maxCount: number, maxChars: number) =>
    keepFirstEntries(field, sentences, maxCount).map((sentence, index) =>
      fitText(`${field}.${index}`, sentence, maxChars),
    );
  return {
    asks: answer.asks,
    understood: fitText("understood", answer.understood, MAX_UNDERSTOOD_CHARS),
    said: fitSentences("said", answer.said, MAX_SAID_SENTENCES, MAX_SAID_SENTENCE_CHARS),
    behaviour: answer.behaviour.map((statement, index) => ({
      id: idByPlace(STATEMENT_ID_LETTER, index),
      statement: fitText(`behaviour.${index}`, statement, MAX_STATEMENT_CHARS),
    })),
    decided: answer.decided.map((point, index) => fitPoint(point, index, fitText)),
    improvements: answer.improvements.map((improvement, index) =>
      fitImprovement(improvement, index, fitText),
    ),
    examined: answer.examined.map((sentence, index) =>
      fitText(`examined.${index}`, sentence, MAX_EXAMINED_SENTENCE_CHARS),
    ),
    market: keepFirstEntries("market", answer.market, MAX_MARKET_ENTRIES).map((entry, index) =>
      fitMarketEntry(entry, index, fitText),
    ),
    out: fitSentences("out", answer.out, MAX_OUT_SENTENCES, MAX_OUT_SENTENCE_CHARS),
    stages: answer.stages.map((stage, index) => fitStage(stage, index, fitText)),
    units: answer.units.map((unit, index) => ({
      ...unit,
      why: fitText(`units.${index}.why`, unit.why, MAX_UNIT_WHY_CHARS),
      holds: [...new Set(unit.holds)],
    })),
    unsettled: answer.unsettled.map(({ what, why, taken }, index) => ({
      what: fitText(`unsettled.${index}.what`, what, MAX_UNSETTLED_WHAT_CHARS),
      why: fitText(`unsettled.${index}.why`, why, MAX_UNSETTLED_WHY_CHARS),
      taken: fitText(`unsettled.${index}.taken`, taken, MAX_UNSETTLED_TAKEN_CHARS),
    })),
    cutFields,
  };
}

function findListsOverCount(answer: FittedInterviewAnswer): ProblemOfAnswer[] {
  const lists = [
    { path: ["behaviour"], count: answer.behaviour.length, most: MAX_STATEMENTS },
    { path: ["decided"], count: answer.decided.length, most: MAX_POINTS },
    { path: ["improvements"], count: answer.improvements.length, most: MAX_IMPROVEMENTS },
    ...answer.improvements.map(({ statements }, index) => ({
      path: ["improvements", index, "statements"],
      count: statements.length,
      most: MAX_STATEMENTS_OF_IMPROVEMENT,
    })),
    { path: ["examined"], count: answer.examined.length, most: MAX_EXAMINED_SENTENCES },
    { path: ["stages"], count: answer.stages.length, most: MAX_STAGES },
    { path: ["units"], count: answer.units.length, most: MAX_UNITS },
    { path: ["unsettled"], count: answer.unsettled.length, most: MAX_UNSETTLED },
  ];
  return lists
    .filter(({ count, most }) => count > most)
    .map(({ path, count, most }) => ({
      path,
      message: `it has ${count} entries, and the most is ${most}`,
    }));
}

function findWorkWithoutItsUnits({ behaviour, decided, units }: FittedInterviewAnswer): ProblemOfAnswer[] {
  if (units.length > 0) {
    if (behaviour.length > 0) return [];
    return [{ path: ["behaviour"], message: "an answer with a unit has at least one statement" }];
  }
  if (behaviour.length === 0 && decided.length === 0) return [];
  return [{ path: ["units"], message: "an answer with no unit has no statement and no point" }];
}

function findNothingBetterNorExamined({ improvements, examined }: FittedInterviewAnswer): ProblemOfAnswer[] {
  if (improvements.length > 0 || examined.length > 0) return [];
  const message = "an answer with no improvement says what was examined, and why it stays as it was asked";
  return [{ path: ["examined"], message }];
}

function findStagesOutOfPlace({ asks, stages, units }: FittedInterviewAnswer): ProblemOfAnswer[] {
  if (stages.length === 0) return [];
  if (asks !== "project") {
    return [
      { path: ["stages"], message: `only a project has stages, and what was asked is of kind ${asks}` },
    ];
  }
  if (units.length > 0) return [];
  return [{ path: ["units"], message: "an answer with stages has the units of the first" }];
}

export function findIntentOverItsLength(
  unit: InterviewUnit,
  index: number,
  answer: Pick<FittedInterviewAnswer, "behaviour" | "decided">,
): ProblemOfAnswer[] {
  const { length } = buildIntentOfUnit(unit, answer);
  if (length <= MAX_OWN_REQUEST_CHARS) return [];
  const name = clipTo(unit.name, MAX_TOLD_NAME_CHARS);
  const message = `the intent of the unit ${name} has ${length} characters, and the most is ${MAX_OWN_REQUEST_CHARS}`;
  return [{ path: ["units", index], message }];
}

function findProblemsOfUnit(
  unit: InterviewUnit,
  index: number,
  answer: FittedInterviewAnswer,
): ProblemOfAnswer[] {
  const name = clipTo(unit.name, MAX_TOLD_NAME_CHARS);
  const known = new Set([...answer.behaviour, ...answer.decided].map(({ id }) => id));
  const unknown = unit.holds
    .filter((id) => !known.has(id))
    .map((id) => {
      const told = clipTo(id, MAX_TOLD_NAME_CHARS);
      return {
        path: ["units", index, "holds"],
        message: `the unit ${name} holds ${told}, and no statement or point has that id`,
      };
    });
  return [...unknown, ...findIntentOverItsLength(unit, index, answer)];
}

export function fitInterviewAnswer(given: unknown): InterviewReading {
  const read = InterviewAnswerSchema.safeParse(given);
  if (!read.success) return { kind: "refused", why: refusalOf(NO_ANSWER, read.error) };
  const answer = fitTextsAndSentences(read.data);
  const problems = [
    ...findListsOverCount(answer),
    ...findWorkWithoutItsUnits(answer),
    ...findNothingBetterNorExamined(answer),
    ...findStagesOutOfPlace(answer),
    ...answer.units.flatMap((unit, index) => findProblemsOfUnit(unit, index, answer)),
  ];
  if (problems.length > 0) return { kind: "refused", why: refusalOf(NO_ANSWER, { issues: problems }) };
  return { kind: "fitted", answer };
}
