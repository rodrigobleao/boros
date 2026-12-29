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

export const MAX_IMPROVEMENTS = 5;
export const MAX_IMPROVEMENT_ASKED_CHARS = 200;
export const MAX_IMPROVEMENT_BETTER_CHARS = 300;
export const MAX_IMPROVEMENT_REASON_CHARS = 300;
export const MAX_IMPROVEMENT_COST_CHARS = 200;
export const MAX_STATEMENTS_OF_IMPROVEMENT = 5;

export const MAX_EXAMINED_SENTENCES = 5;
export const MAX_EXAMINED_SENTENCE_CHARS = 200;

export const MAX_MARKET_ENTRIES = 8;
export const MAX_MARKET_DOES_CHARS = 300;

export const MAX_OUT_SENTENCES = 10;
export const MAX_OUT_SENTENCE_CHARS = 200;

export const MAX_STAGES = 8;
export const MAX_STAGE_NAME_CHARS = 100;
export const MAX_STAGE_ENDS_CHARS = 300;
export const MAX_STAGE_WHY_CHARS = 200;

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
export const IMPROVEMENT_ID_LETTER = "i";
export const MARKET_ID_LETTER = "m";
export const STAGE_ID_LETTER = "s";

export const KINDS_OF_WORK_ASKED = ["project", "feature", "fix", "upkeep"] as const;

export const COSTS_OF_CHANGE_AS_SHOWN = ["one-way", "costly", "cheap"] as const;

const BLANK_TEXT = "the text is blank";
const NOT_BLANK = /\S/;
const NO_STATEMENT = "an improvement has at least one statement";
const ON_LINES = "the text is on more than one line";
const ON_ONE_LINE = /^[^\r\n]*$/;

const TextOnOneLineSchema = z.string().overwrite(oneLine).min(1, BLANK_TEXT);
const PathAsWrittenSchema = z.string().regex(NOT_BLANK, BLANK_TEXT);
const AddressAsWrittenSchema = z.string().regex(NOT_BLANK, BLANK_TEXT).regex(ON_ONE_LINE, ON_LINES);

const PageSourceSchema = z.object({
  kind: z.literal("page"),
  address: AddressAsWrittenSchema,
  quote: TextOnOneLineSchema,
});
export type InterviewPageSource = Readonly<z.infer<typeof PageSourceSchema>>;

const SourceSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.enum(["code", "rule"]),
    path: PathAsWrittenSchema,
    line: z.number().int().positive().optional(),
    quote: TextOnOneLineSchema,
  }),
  PageSourceSchema,
  z.object({ kind: z.literal("judgment") }),
]);
export type InterviewSource = Readonly<z.infer<typeof SourceSchema>>;

export const InterviewAnswerSchema = z.object({
  asks: z.enum(KINDS_OF_WORK_ASKED),
  understood: TextOnOneLineSchema,
  said: z.array(TextOnOneLineSchema).default([]),
  behaviour: z.array(TextOnOneLineSchema),
  decided: z.array(
    z.object({
      point: TextOnOneLineSchema,
      taken: TextOnOneLineSchema,
      reason: TextOnOneLineSchema,
      source: SourceSchema,
      change: z.enum(COSTS_OF_CHANGE_AS_SHOWN),
    }),
  ),
  improvements: z.array(
    z.object({
      asked: TextOnOneLineSchema,
      better: TextOnOneLineSchema,
      reason: TextOnOneLineSchema,
      source: SourceSchema,
      cost: TextOnOneLineSchema,
      replaces: z.array(TextOnOneLineSchema),
      statements: z.array(TextOnOneLineSchema).min(1, NO_STATEMENT),
      unit: TextOnOneLineSchema.optional(),
    }),
  ),
  examined: z.array(TextOnOneLineSchema),
  market: z.array(z.object({ does: TextOnOneLineSchema, source: PageSourceSchema })),
  out: z.array(TextOnOneLineSchema).default([]),
  stages: z.array(
    z.object({ name: TextOnOneLineSchema, ends: TextOnOneLineSchema, why: TextOnOneLineSchema }),
  ),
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
