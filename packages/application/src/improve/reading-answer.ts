import { z } from "zod";
import {
  CERTAINTIES_OF_CAUSE,
  judgementFields,
  OWNERS_OF_CAUSE,
  ProposalOfFindingSchema,
  SIZES_OF_CHANGE,
} from "../readings/reading.ts";

export const MAX_FINDINGS_OF_READING = 3;

const WordsSchema = z.string().trim().min(1);

const MendedAnswerSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("none") }),
  z.object({ kind: z.literal("stream"), stream: z.string() }),
  z.object({ kind: z.literal("commit"), commit: WordsSchema }),
]);
export type MendedAnswer = z.infer<typeof MendedAnswerSchema>;

export const FindingAnswerSchema = z.object({
  signals: z.array(z.string()),
  happened: WordsSchema,
  quote: z.string(),
  cause: WordsSchema,
  ...judgementFields,
  mended: MendedAnswerSchema,
  proposal: ProposalOfFindingSchema.optional(),
  mayBeWrong: WordsSchema,
});
export type FindingAnswer = z.infer<typeof FindingAnswerSchema>;

export const ReadingAnswerSchema = z.object({
  findings: z.array(FindingAnswerSchema),
  unexplained: z.array(z.string()),
});
export type ReadingAnswer = z.infer<typeof ReadingAnswerSchema>;

const MENDED_JSON_SCHEMA = {
  description:
    "What mends the cause already, as you found it in the list of streams or in the history of the trunk: a stream by its name, a commit by its id, or none",
  anyOf: [
    {
      type: "object",
      properties: { kind: { type: "string", enum: ["none"] } },
      required: ["kind"],
      additionalProperties: false,
    },
    {
      type: "object",
      properties: { kind: { type: "string", enum: ["stream"] }, stream: { type: "string" } },
      required: ["kind", "stream"],
      additionalProperties: false,
    },
    {
      type: "object",
      properties: { kind: { type: "string", enum: ["commit"] }, commit: { type: "string" } },
      required: ["kind", "commit"],
      additionalProperties: false,
    },
  ],
} as const;

export const PROPOSAL_JSON_SCHEMA = {
  type: "object",
  description:
    "What to change. Leave it out when something mends the cause already, or when you know of none",
  properties: {
    change: { type: "string", description: "What must be true once it is changed, and not how to do it" },
    size: { type: "string", enum: SIZES_OF_CHANGE },
    number: {
      type: "string",
      description: "Which number of which signal should move once it is changed, and to what",
    },
  },
  required: ["change", "size", "number"],
  additionalProperties: false,
} as const;

export const FINDING_JSON_SCHEMA = {
  type: "object",
  properties: {
    signals: {
      type: "array",
      description: "The numbers of the signals that it rests on, one at least, each as S1",
      items: { type: "string" },
    },
    happened: { type: "string", description: "What happened, in one or two sentences" },
    quote: {
      type: "string",
      description:
        "What shows it, copied word for word from the history of a stream that one of these signals names. A finding whose quote is not there is dropped, also when it is in the list of the other streams",
    },
    cause: { type: "string", description: "Why it happened" },
    certainty: {
      type: "string",
      enum: CERTAINTIES_OF_CAUSE,
      description: "certain when you read what shows the cause, guess otherwise",
    },
    belongsTo: {
      type: "string",
      enum: OWNERS_OF_CAUSE,
      description:
        "Where the cause is: in what was asked, in the plan of it, in the code of the project, in boros, the program that gives the work to agents and judges it, or outside them all, as in the machine or at a vendor",
    },
    mended: MENDED_JSON_SCHEMA,
    proposal: PROPOSAL_JSON_SCHEMA,
    mayBeWrong: { type: "string", description: "Why this finding may be wrong" },
  },
  required: ["signals", "happened", "quote", "cause", "certainty", "belongsTo", "mended", "mayBeWrong"],
  additionalProperties: false,
} as const;

export const READING_JSON_SCHEMA = {
  type: "object",
  properties: {
    findings: {
      type: "array",
      description: `What is behind the signals, one entry for each cause, ${MAX_FINDINGS_OF_READING} at most. Empty when nothing shows a cause`,
      items: FINDING_JSON_SCHEMA,
    },
    unexplained: {
      type: "array",
      description: "The numbers of the signals that you could not explain, each as S1",
      items: { type: "string" },
    },
  },
  required: ["findings", "unexplained"],
  additionalProperties: false,
} as const;
