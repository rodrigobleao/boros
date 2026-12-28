import type { z } from "zod";
import type { InterviewAnswerSchema } from "../requests/interview-answer.ts";
import { type FittedInterviewAnswer, fitInterviewAnswer } from "../requests/interview-fitting.ts";

export type GivenInterviewAnswer = z.input<typeof InterviewAnswerSchema>;
export type GivenInterviewPoint = GivenInterviewAnswer["decided"][number];
export type GivenInterviewUnit = GivenInterviewAnswer["units"][number];

export function givenInterviewPoint(changed: Partial<GivenInterviewPoint> = {}): GivenInterviewPoint {
  return {
    point: "Which separator the file has",
    taken: "The file has a comma between two fields",
    reason: "The other export of the project has one",
    source: { kind: "code", path: "src/export.ts", line: 12, quote: 'const SEPARATOR = ",";' },
    change: "cheap",
    ...changed,
  };
}

export function givenInterviewUnit(changed: Partial<GivenInterviewUnit> = {}): GivenInterviewUnit {
  return {
    name: "export-orders",
    why: "Orders can be read outside the shop",
    holds: ["b1"],
    after: [],
    ...changed,
  };
}

export const givenUnsettled: GivenInterviewAnswer["unsettled"][number] = {
  what: "Whether a refund is an order",
  why: "No file of the project says it",
  taken: "A refund is left out",
};

export function givenInterviewAnswer(changed: Partial<GivenInterviewAnswer> = {}): GivenInterviewAnswer {
  return {
    understood: "The owner wants the orders of a month in a file",
    said: ["The file is a CSV"],
    behaviour: ["With two orders in the month, the file has two lines after its header"],
    decided: [givenInterviewPoint()],
    out: ["No order is changed"],
    units: [givenInterviewUnit()],
    unsettled: [givenUnsettled],
    ...changed,
  };
}

export function fittedInterviewAnswerFrom(given: unknown): FittedInterviewAnswer {
  const reading = fitInterviewAnswer(given);
  if (reading.kind === "refused") throw new Error(reading.why);
  return reading.answer;
}

export function whyInterviewAnswerRefused(given: unknown): string {
  const reading = fitInterviewAnswer(given);
  if (reading.kind === "fitted") throw new Error("The answer was fitted and not refused.");
  return reading.why;
}
