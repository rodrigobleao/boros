import { clipTo, type ProblemOfAnswer, refusalOf } from "../agent/ask-runtime.ts";
import {
  COSTS_OF_CHANGE_AS_SHOWN,
  type InterviewAnswer,
  InterviewAnswerSchema,
  MAX_INTENT_CHARS,
  MAX_OUT_SENTENCE_CHARS,
  MAX_OUT_SENTENCES,
  MAX_POINT_CHARS,
  MAX_POINT_REASON_CHARS,
  MAX_POINT_TAKEN_CHARS,
  MAX_POINTS,
  MAX_QUOTE_CHARS,
  MAX_SAID_SENTENCE_CHARS,
  MAX_SAID_SENTENCES,
  MAX_STATEMENT_CHARS,
  MAX_STATEMENTS,
  MAX_UNDERSTOOD_CHARS,
  MAX_UNIT_WHY_CHARS,
  MAX_UNITS,
  MAX_UNSETTLED,
  MAX_UNSETTLED_TAKEN_CHARS,
  MAX_UNSETTLED_WHAT_CHARS,
  MAX_UNSETTLED_WHY_CHARS,
  POINT_ID_LETTER,
  STATEMENT_ID_LETTER,
} from "./interview-answer.ts";

export type InterviewStatement = { readonly id: string; readonly statement: string };

export type InterviewPoint = Readonly<InterviewAnswer["decided"][number]> & { readonly id: string };

export type InterviewUnit = Readonly<InterviewAnswer["units"][number]>;

export type FittedInterviewAnswer = {
  readonly understood: string;
  readonly said: readonly string[];
  readonly behaviour: readonly InterviewStatement[];
  readonly decided: readonly InterviewPoint[];
  readonly out: readonly string[];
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

function idByPlace(letter: string, index: number): string {
  return `${letter}${index + 1}`;
}

type CutText = (text: string, maxChars: number) => string;

type FitText = (field: string, text: string, maxChars: number, cutText?: CutText) => string;

type SourceOfPoint = InterviewAnswer["decided"][number]["source"];

function cutTextToFirstChars(text: string, maxChars: number): string {
  return text.slice(0, maxChars);
}

function fitQuoteOfSource(source: SourceOfPoint, field: string, fitText: FitText): SourceOfPoint {
  switch (source.kind) {
    case "judgment":
      return source;
    case "code":
    case "rule":
      return { ...source, quote: fitText(field, source.quote, MAX_QUOTE_CHARS) };
    case "page":
      // why: a mark would put words in the quote that the fetched text does not hold, and its first characters are still there; held by "is kept with the first characters of a quote as long as a finding may hold"
      return { ...source, quote: fitText(field, source.quote, MAX_QUOTE_CHARS, cutTextToFirstChars) };
  }
}

function fitPoint(
  point: InterviewAnswer["decided"][number],
  index: number,
  fitText: FitText,
): InterviewPoint {
  const field = `decided.${index}`;
  return {
    id: idByPlace(POINT_ID_LETTER, index),
    point: fitText(`${field}.point`, point.point, MAX_POINT_CHARS),
    taken: fitText(`${field}.taken`, point.taken, MAX_POINT_TAKEN_CHARS),
    reason: fitText(`${field}.reason`, point.reason, MAX_POINT_REASON_CHARS),
    source: fitQuoteOfSource(point.source, `${field}.source.quote`, fitText),
    change: point.change,
  };
}

function fitTextsAndSentences(answer: InterviewAnswer): FittedInterviewAnswer {
  const cutFields: string[] = [];
  const fitText: FitText = (field, text, maxChars, cutText = clipTo) => {
    if (text.length > maxChars) cutFields.push(field);
    return cutText(text, maxChars);
  };
  const fitSentences = (field: string, sentences: string[], maxCount: number, maxChars: number) => {
    if (sentences.length > maxCount) cutFields.push(field);
    return sentences
      .slice(0, maxCount)
      .map((sentence, index) => fitText(`${field}.${index}`, sentence, maxChars));
  };
  return {
    understood: fitText("understood", answer.understood, MAX_UNDERSTOOD_CHARS),
    said: fitSentences("said", answer.said, MAX_SAID_SENTENCES, MAX_SAID_SENTENCE_CHARS),
    behaviour: answer.behaviour.map((statement, index) => ({
      id: idByPlace(STATEMENT_ID_LETTER, index),
      statement: fitText(`behaviour.${index}`, statement, MAX_STATEMENT_CHARS),
    })),
    decided: answer.decided.map((point, index) => fitPoint(point, index, fitText)),
    out: fitSentences("out", answer.out, MAX_OUT_SENTENCES, MAX_OUT_SENTENCE_CHARS),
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
    { field: "behaviour", count: answer.behaviour.length, most: MAX_STATEMENTS },
    { field: "decided", count: answer.decided.length, most: MAX_POINTS },
    { field: "units", count: answer.units.length, most: MAX_UNITS },
    { field: "unsettled", count: answer.unsettled.length, most: MAX_UNSETTLED },
  ];
  return lists
    .filter(({ count, most }) => count > most)
    .map(({ field, count, most }) => ({
      path: [field],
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
  const { length } = buildIntentOfUnit(unit, answer);
  if (length <= MAX_INTENT_CHARS) return unknown;
  const tooLong = `the intent of the unit ${name} has ${length} characters, and the most is ${MAX_INTENT_CHARS}`;
  return [...unknown, { path: ["units", index], message: tooLong }];
}

export function fitInterviewAnswer(given: unknown): InterviewReading {
  const read = InterviewAnswerSchema.safeParse(given);
  if (!read.success) return { kind: "refused", why: refusalOf(NO_ANSWER, read.error) };
  const answer = fitTextsAndSentences(read.data);
  const problems = [
    ...findListsOverCount(answer),
    ...findWorkWithoutItsUnits(answer),
    ...answer.units.flatMap((unit, index) => findProblemsOfUnit(unit, index, answer)),
  ];
  if (problems.length > 0) return { kind: "refused", why: refusalOf(NO_ANSWER, { issues: problems }) };
  return { kind: "fitted", answer };
}
