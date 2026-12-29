import {
  MAX_IMPROVEMENT_ASKED_CHARS,
  MAX_IMPROVEMENT_BETTER_CHARS,
  MAX_IMPROVEMENT_COST_CHARS,
  MAX_IMPROVEMENT_REASON_CHARS,
  MAX_MARKET_DOES_CHARS,
  MAX_QUOTE_CHARS,
  MAX_STATEMENT_CHARS,
  MAX_STATEMENTS_OF_IMPROVEMENT,
  STATEMENT_ID_LETTER,
} from "./interview-answer.ts";

export const SOURCE_JSON_SCHEMA = {
  description: "What the choice rests on: a line of the project, a rule of the project, or your own judgment",
  anyOf: [
    {
      type: "object",
      properties: {
        kind: {
          type: "string",
          enum: ["code", "rule"],
          description: "code for a line of the project, rule for a rule that the project wrote down",
        },
        path: { type: "string", description: "The file, as a path from the root of the repository" },
        line: { type: "integer", description: "The line where the quoted words start, when you know it" },
        quote: {
          type: "string",
          description: `The words of the file that show it, copied word for word. At most ${MAX_QUOTE_CHARS} characters`,
        },
      },
      required: ["kind", "path", "quote"],
      additionalProperties: false,
    },
    {
      type: "object",
      properties: {
        kind: {
          type: "string",
          enum: ["judgment"],
          description: "judgment when no line and no rule of the project says it",
        },
      },
      required: ["kind"],
      additionalProperties: false,
    },
  ],
} as const;

export const IMPROVEMENT_JSON_SCHEMA = {
  type: "object",
  properties: {
    asked: {
      type: "string",
      description: `What was asked that could be better. At most ${MAX_IMPROVEMENT_ASKED_CHARS} characters`,
    },
    better: {
      type: "string",
      description: `What would be better. At most ${MAX_IMPROVEMENT_BETTER_CHARS} characters`,
    },
    reason: {
      type: "string",
      description: `Why it is better than what was asked. At most ${MAX_IMPROVEMENT_REASON_CHARS} characters`,
    },
    source: SOURCE_JSON_SCHEMA,
    cost: {
      type: "string",
      description: `What it costs against what was asked: more work, a longer wait, something given up. At most ${MAX_IMPROVEMENT_COST_CHARS} characters`,
    },
    replaces: {
      type: "array",
      description: `The statements of behaviour whose place it would take, each named by its letter and its place: ${STATEMENT_ID_LETTER}1 is the first. Empty when it adds to what was asked and takes the place of nothing. An answer with two improvements that replace the same statement is refused`,
      items: { type: "string" },
    },
    statements: {
      type: "array",
      description: `What the work does once the improvement is taken, each statement as one of behaviour: of all that is said here, only these reach whoever does the work. 1 to ${MAX_STATEMENTS_OF_IMPROVEMENT} statements of at most ${MAX_STATEMENT_CHARS} characters each: an answer with none or with more is refused`,
      items: { type: "string" },
    },
    unit: {
      type: "string",
      description:
        "The name of the unit of this answer that would hold the statements. Needed only when replaces is empty: otherwise the first unit that holds a replaced statement holds them",
    },
  },
  required: ["asked", "better", "reason", "source", "cost", "replaces", "statements"],
  additionalProperties: false,
} as const;

export const MARKET_JSON_SCHEMA = {
  type: "object",
  properties: {
    does: {
      type: "string",
      description: `Who does it, and what they do. At most ${MAX_MARKET_DOES_CHARS} characters`,
    },
    source: {
      type: "object",
      description: "The page that says it. An entry whose page does not hold its quote is left out",
      properties: {
        kind: { type: "string", enum: ["page"], description: "page, and nothing else" },
        address: { type: "string", description: "The address of the page, exactly as it was handed to you" },
        quote: {
          type: "string",
          description: `The words of the page that show it, copied word for word. At most ${MAX_QUOTE_CHARS} characters`,
        },
      },
      required: ["kind", "address", "quote"],
      additionalProperties: false,
    },
  },
  required: ["does", "source"],
  additionalProperties: false,
} as const;
