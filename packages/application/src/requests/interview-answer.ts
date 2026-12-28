import { IntentSchema } from "@boros/kernel";
import { z } from "zod";
import { oneLine } from "../shared/text.ts";

export const MAX_UNDERSTOOD_CHARS = 500;

export const MAX_SAID_SENTENCES = 10;
export const MAX_SAID_SENTENCE_CHARS = 200;

export const MAX_STATEMENTS = 30;
export const MAX_STATEMENT_CHARS = 300;

export const MAX_POINTS = 12;
export const MAX_POINT_CHARS = 200;
export const MAX_POINT_TAKEN_CHARS = 300;
export const MAX_POINT_REASON_CHARS = 300;
export const MAX_QUOTE_CHARS = 200;

export const MAX_OUT_SENTENCES = 10;
export const MAX_OUT_SENTENCE_CHARS = 200;

export const MAX_UNITS = 8;
export const MAX_UNIT_WHY_CHARS = 300;

export const MAX_UNSETTLED = 3;
export const MAX_UNSETTLED_WHAT_CHARS = 200;
export const MAX_UNSETTLED_WHY_CHARS = 300;
export const MAX_UNSETTLED_TAKEN_CHARS = 300;

// unobservable: types: the kernel always says how long an intent may be, so no test finds this value missing
export const MAX_INTENT_CHARS = IntentSchema.maxLength ?? Number.POSITIVE_INFINITY;

export const STATEMENT_ID_LETTER = "b";
export const POINT_ID_LETTER = "d";

export const COSTS_OF_CHANGE_AS_SHOWN = ["one-way", "costly", "cheap"] as const;

const BLANK_TEXT = "the text is blank";
const NOT_BLANK = /\S/;
const ON_LINES = "the text is on more than one line";
const ON_ONE_LINE = /^[^\r\n]*$/;

const TextOnOneLineSchema = z.string().overwrite(oneLine).min(1, BLANK_TEXT);
const PathAsWrittenSchema = z.string().regex(NOT_BLANK, BLANK_TEXT);
const AddressAsWrittenSchema = z.string().regex(NOT_BLANK, BLANK_TEXT).regex(ON_ONE_LINE, ON_LINES);

const SourceOfPointSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.enum(["code", "rule"]),
    path: PathAsWrittenSchema,
    line: z.number().int().positive().optional(),
    quote: TextOnOneLineSchema,
  }),
  z.object({ kind: z.literal("page"), address: AddressAsWrittenSchema, quote: TextOnOneLineSchema }),
  z.object({ kind: z.literal("judgment") }),
]);

export const InterviewAnswerSchema = z.object({
  understood: TextOnOneLineSchema,
  said: z.array(TextOnOneLineSchema).default([]),
  behaviour: z.array(TextOnOneLineSchema),
  decided: z.array(
    z.object({
      point: TextOnOneLineSchema,
      taken: TextOnOneLineSchema,
      reason: TextOnOneLineSchema,
      source: SourceOfPointSchema,
      change: z.enum(COSTS_OF_CHANGE_AS_SHOWN),
    }),
  ),
  out: z.array(TextOnOneLineSchema).default([]),
  units: z.array(
    z.object({
      name: TextOnOneLineSchema,
      why: TextOnOneLineSchema,
      holds: z.array(TextOnOneLineSchema),
      after: z.array(TextOnOneLineSchema).default([]),
    }),
  ),
  unsettled: z.array(
    z.object({ what: TextOnOneLineSchema, why: TextOnOneLineSchema, taken: TextOnOneLineSchema }),
  ),
});
export type InterviewAnswer = z.infer<typeof InterviewAnswerSchema>;

const SOURCE_JSON_SCHEMA = {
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

const POINT_JSON_SCHEMA = {
  type: "object",
  properties: {
    point: {
      type: "string",
      description: `What the command left open. At most ${MAX_POINT_CHARS} characters`,
    },
    taken: {
      type: "string",
      description: `What is taken. It must be understood without its point: of all that is said here, only this reaches whoever does the work. At most ${MAX_POINT_TAKEN_CHARS} characters`,
    },
    reason: {
      type: "string",
      description: `Why this is taken and not something else. At most ${MAX_POINT_REASON_CHARS} characters`,
    },
    source: SOURCE_JSON_SCHEMA,
    change: {
      type: "string",
      enum: COSTS_OF_CHANGE_AS_SHOWN,
      description: "What it costs to take something else later. one-way when it cannot be taken back",
    },
  },
  required: ["point", "taken", "reason", "source", "change"],
  additionalProperties: false,
} as const;

const UNIT_JSON_SCHEMA = {
  type: "object",
  properties: {
    name: {
      type: "string",
      description: "Two to four words that name the unit, in lower case, joined by dashes",
    },
    why: {
      type: "string",
      description: `What the unit is for. It opens the request that the unit becomes. At most ${MAX_UNIT_WHY_CHARS} characters`,
    },
    holds: {
      type: "array",
      description: `The statements and the points that the unit carries out, each named by its letter and its place, counted from 1: ${STATEMENT_ID_LETTER}1 is the first of behaviour, ${POINT_ID_LETTER}1 the first of decided. The why of the unit, its statements and what is taken for its points, a line each, have at most ${MAX_INTENT_CHARS} characters together: an answer with a longer unit is refused`,
      items: { type: "string" },
    },
    after: {
      type: "array",
      description:
        "What has to be done before the unit: names of other units of this answer, or of streams of the project. Empty when nothing has to",
      items: { type: "string" },
    },
  },
  required: ["name", "why", "holds", "after"],
  additionalProperties: false,
} as const;

const UNSETTLED_JSON_SCHEMA = {
  type: "object",
  properties: {
    what: {
      type: "string",
      description: `What could not be settled. At most ${MAX_UNSETTLED_WHAT_CHARS} characters`,
    },
    why: {
      type: "string",
      description: `Why it could not be settled. At most ${MAX_UNSETTLED_WHY_CHARS} characters`,
    },
    taken: {
      type: "string",
      description: `What the work does meanwhile. At most ${MAX_UNSETTLED_TAKEN_CHARS} characters`,
    },
  },
  required: ["what", "why", "taken"],
  additionalProperties: false,
} as const;

export const INTERVIEW_JSON_SCHEMA = {
  type: "object",
  properties: {
    understood: {
      type: "string",
      description: `One paragraph: what was asked and what it is for, as you read it. When the command says too little to work on, say that here, and answer no statement, no point and no unit. At most ${MAX_UNDERSTOOD_CHARS} characters`,
    },
    said: {
      type: "array",
      description: `What the command itself settled, a sentence each, and nothing that you chose. At most ${MAX_SAID_SENTENCES} sentences of at most ${MAX_SAID_SENTENCE_CHARS} characters each`,
      items: { type: "string" },
    },
    behaviour: {
      type: "array",
      description: `The whole behaviour of what was asked, one statement each, as a test could check it: in which case, what happens, what is seen. At most ${MAX_STATEMENTS} statements of at most ${MAX_STATEMENT_CHARS} characters each: an answer with more statements is refused`,
      items: { type: "string" },
    },
    decided: {
      type: "array",
      description: `Each point that the command left open, already decided. At most ${MAX_POINTS} points: an answer with more is refused`,
      items: POINT_JSON_SCHEMA,
    },
    out: {
      type: "array",
      description: `What the work will not do, a sentence each. At most ${MAX_OUT_SENTENCES} sentences of at most ${MAX_OUT_SENTENCE_CHARS} characters each`,
      items: { type: "string" },
    },
    units: {
      type: "array",
      description: `The work, cut into units that each become a request of their own. None when the command says too little to work on. At most ${MAX_UNITS} units: an answer with more is refused`,
      items: UNIT_JSON_SCHEMA,
    },
    unsettled: {
      type: "array",
      description: `What could not be settled by reading the project. Empty when everything was. At most ${MAX_UNSETTLED} entries: an answer with more is refused`,
      items: UNSETTLED_JSON_SCHEMA,
    },
  },
  required: ["understood", "said", "behaviour", "decided", "out", "units", "unsettled"],
  additionalProperties: false,
} as const;
