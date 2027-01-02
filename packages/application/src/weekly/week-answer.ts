import { z } from "zod";
import { FINDING_JSON_SCHEMA, FindingAnswerSchema, PROPOSAL_JSON_SCHEMA } from "../improve/reading-answer.ts";
import { NUMBERS_OF_WEEK, WAYS_OF_TREND } from "../readings/week-reading.ts";

export const MAX_FINDINGS_OF_WEEK = 5;
export const MAX_TRENDS_OF_WEEK = 5;
export const MAX_QUESTIONS_OF_WEEK = 2;
export const MAX_QUESTION_CHARS = 200;

const FindingOfWeekAnswerSchema = FindingAnswerSchema.omit({ signals: true }).extend({
  streams: z.array(z.string()),
  knownFrom: z.string().optional(),
  question: z.string().optional(),
});
export type FindingOfWeekAnswer = z.infer<typeof FindingOfWeekAnswerSchema>;

const TrendAnswerSchema = z.object({
  number: z.string(),
  went: z.enum(WAYS_OF_TREND),
  was: z.number(),
  is: z.number(),
});
export type TrendAnswer = z.infer<typeof TrendAnswerSchema>;

export const WeekAnswerSchema = z.object({
  findings: z.array(FindingOfWeekAnswerSchema),
  unexplained: z.array(z.string()),
  trends: z.array(TrendAnswerSchema),
});
export type WeekAnswer = z.infer<typeof WeekAnswerSchema>;

const { signals: _ofDaysAlone, ...FIELDS_OF_EVERY_FINDING } = FINDING_JSON_SCHEMA.properties;

const FINDING_OF_WEEK_JSON_SCHEMA = {
  type: "object",
  properties: {
    streams: {
      type: "array",
      description:
        "The streams of the table that it rests on, by their names, with one at least whose history is given",
      items: { type: "string" },
    },
    ...FIELDS_OF_EVERY_FINDING,
    quote: {
      type: "string",
      description:
        "What shows it, copied word for word from the history of one of these streams. A finding whose quote is not in a history that is given is dropped, also when it is in the table",
    },
    proposal: {
      ...PROPOSAL_JSON_SCHEMA,
      properties: {
        ...PROPOSAL_JSON_SCHEMA.properties,
        number: {
          type: "string",
          description:
            "Which number of the sums, or of which stream, should move once it is changed, and to what",
        },
      },
    },
    knownFrom: {
      type: "string",
      description:
        "Only when a daily reading told this cause and it came back after that: the toldAt of that finding, as it is written. Without it, a finding that a daily reading told is dropped",
    },
    question: {
      type: "string",
      description: `Only for a finding that others outside this project have too, and for ${MAX_QUESTIONS_OF_WEEK} findings at most: a question on how they solve it, for a run that searches the web and knows nothing of this project. One line of at most ${MAX_QUESTION_CHARS} characters. It leaves this machine: one that holds a name of the project, of its repository, of a stream, of a file or of a person, or an address, is dropped`,
    },
  },
  required: ["streams", ...FINDING_JSON_SCHEMA.required.filter((field) => field !== "signals")],
  additionalProperties: false,
} as const;

export const WEEK_JSON_SCHEMA = {
  type: "object",
  properties: {
    findings: {
      type: "array",
      description: `What the week shows, one entry for each cause, ${MAX_FINDINGS_OF_WEEK} at most. Empty when it shows nothing that a day did not`,
      items: FINDING_OF_WEEK_JSON_SCHEMA,
    },
    unexplained: {
      type: "array",
      description:
        "The names of the streams, of those whose history is given, whose course you could not explain",
      items: { type: "string" },
    },
    trends: {
      type: "array",
      description: `What got better or worse, ${MAX_TRENDS_OF_WEEK} at most, each from the sums. One whose numbers are not in the sums, or do not go the way that it says, is dropped`,
      items: {
        type: "object",
        properties: {
          number: { type: "string", enum: NUMBERS_OF_WEEK },
          went: { type: "string", enum: WAYS_OF_TREND },
          was: {
            type: "number",
            description: "What it was in one of the weeks before, as the sums write it",
          },
          is: { type: "number", description: "What it is in the week that you read, as the sums write it" },
        },
        required: ["number", "went", "was", "is"],
        additionalProperties: false,
      },
    },
  },
  required: ["findings", "unexplained", "trends"],
  additionalProperties: false,
} as const;
