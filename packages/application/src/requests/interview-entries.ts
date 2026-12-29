import {
  IMPROVEMENT_ID_LETTER,
  type InterviewAnswer,
  type InterviewPageSource,
  type InterviewSource,
  MARKET_ID_LETTER,
  MAX_IMPROVEMENT_ASKED_CHARS,
  MAX_IMPROVEMENT_BETTER_CHARS,
  MAX_IMPROVEMENT_COST_CHARS,
  MAX_IMPROVEMENT_REASON_CHARS,
  MAX_MARKET_DOES_CHARS,
  MAX_POINT_CHARS,
  MAX_POINT_REASON_CHARS,
  MAX_POINT_TAKEN_CHARS,
  MAX_QUOTE_CHARS,
  MAX_STAGE_ENDS_CHARS,
  MAX_STAGE_NAME_CHARS,
  MAX_STAGE_WHY_CHARS,
  MAX_STATEMENT_CHARS,
  POINT_ID_LETTER,
  STAGE_ID_LETTER,
} from "./interview-answer.ts";
import type {
  InterviewImprovement,
  InterviewMarketEntry,
  InterviewPoint,
  InterviewStage,
} from "./interview-fitting.ts";

export function idByPlace(letter: string, index: number): string {
  return `${letter}${index + 1}`;
}

type CutText = (text: string, maxChars: number) => string;

export type FitText = (field: string, text: string, maxChars: number, cutText?: CutText) => string;

function cutTextToFirstChars(text: string, maxChars: number): string {
  return text.slice(0, maxChars);
}

function fitQuoteOfPage(source: InterviewPageSource, field: string, fitText: FitText): InterviewPageSource {
  // why: a mark would put words in the quote that the fetched text does not hold, and its first characters are still there; held by "is kept with the first characters of a quote as long as a finding may hold"
  return { ...source, quote: fitText(field, source.quote, MAX_QUOTE_CHARS, cutTextToFirstChars) };
}

function fitQuoteOfSource(source: InterviewSource, field: string, fitText: FitText): InterviewSource {
  switch (source.kind) {
    case "judgment":
      return source;
    case "code":
    case "rule":
      return { ...source, quote: fitText(field, source.quote, MAX_QUOTE_CHARS) };
    case "page":
      return fitQuoteOfPage(source, field, fitText);
  }
}

export function fitPoint(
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

export function fitImprovement(
  improvement: InterviewAnswer["improvements"][number],
  index: number,
  fitText: FitText,
): InterviewImprovement {
  const field = `improvements.${index}`;
  return {
    ...improvement,
    id: idByPlace(IMPROVEMENT_ID_LETTER, index),
    asked: fitText(`${field}.asked`, improvement.asked, MAX_IMPROVEMENT_ASKED_CHARS),
    better: fitText(`${field}.better`, improvement.better, MAX_IMPROVEMENT_BETTER_CHARS),
    reason: fitText(`${field}.reason`, improvement.reason, MAX_IMPROVEMENT_REASON_CHARS),
    source: fitQuoteOfSource(improvement.source, `${field}.source.quote`, fitText),
    cost: fitText(`${field}.cost`, improvement.cost, MAX_IMPROVEMENT_COST_CHARS),
    replaces: [...new Set(improvement.replaces)],
    statements: improvement.statements.map((statement, place) =>
      fitText(`${field}.statements.${place}`, statement, MAX_STATEMENT_CHARS),
    ),
  };
}

export function fitMarketEntry(
  { does, source }: InterviewAnswer["market"][number],
  index: number,
  fitText: FitText,
): InterviewMarketEntry {
  const field = `market.${index}`;
  return {
    id: idByPlace(MARKET_ID_LETTER, index),
    does: fitText(`${field}.does`, does, MAX_MARKET_DOES_CHARS),
    source: fitQuoteOfPage(source, `${field}.source.quote`, fitText),
  };
}

export function fitStage(
  { name, ends, why }: InterviewAnswer["stages"][number],
  index: number,
  fitText: FitText,
): InterviewStage {
  const field = `stages.${index}`;
  return {
    id: idByPlace(STAGE_ID_LETTER, index),
    name: fitText(`${field}.name`, name, MAX_STAGE_NAME_CHARS),
    ends: fitText(`${field}.ends`, ends, MAX_STAGE_ENDS_CHARS),
    why: fitText(`${field}.why`, why, MAX_STAGE_WHY_CHARS),
  };
}
