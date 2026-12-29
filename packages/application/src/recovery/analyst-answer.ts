import { canGoOnPastForecast, type Effect, MAX_SUMMARY_CHARS } from "@boros/kernel";
import { z } from "zod";

export const ReasonSchema = z.string().trim().min(1);

export const AnalystAnswerSchema = z.discriminatedUnion("answer", [
  z.object({ answer: z.literal("go_on"), forecastUsd: z.number().positive(), why: ReasonSchema }),
  z.object({ answer: z.literal("replan"), why: ReasonSchema }),
  z.object({ answer: z.literal("end"), why: ReasonSchema }),
]);
export type AnalystAnswer = z.infer<typeof AnalystAnswerSchema>;

const GO_ON = "go_on";

const WHAT_REPLAN_AND_END_DO =
  "replan: the step that the work is at and every step after it get a new plan, which brings a new forecast. end: the work stops here, unfinished, and what was done is kept";

const WHY_OF_REPLAN_AND_END = `With replan, why the rest needs a new plan, in one sentence: it is what the planner will read. With end, the reason the work ends, in one sentence: it is what the owner of the work will read. At most ${MAX_SUMMARY_CHARS} characters`;

export const ANALYST_JSON_SCHEMA = {
  type: "object",
  properties: {
    answer: {
      type: "string",
      enum: [GO_ON, "replan", "end"],
      description: `go_on: the work goes on as it is planned, under the new forecast. ${WHAT_REPLAN_AND_END_DO}`,
    },
    forecastUsd: {
      type: "number",
      description:
        "Only with go_on, which is refused without it: the new forecast, in dollars, which is what the whole work will have cost when it is done, with what it already spent and this session in it. One that is not above what was spent is refused",
    },
    why: {
      type: "string",
      description: `With go_on, why the work costs that much, in a sentence or two. ${WHY_OF_REPLAN_AND_END}`,
    },
  },
  required: ["answer", "why"],
  additionalProperties: false,
} as const;

export const ANALYST_JSON_SCHEMA_WHEN_NOTHING_MOVED = {
  type: "object",
  properties: {
    answer: { type: "string", enum: ["replan", "end"], description: WHAT_REPLAN_AND_END_DO },
    why: { type: "string", description: WHY_OF_REPLAN_AND_END },
  },
  required: ["answer", "why"],
  additionalProperties: false,
} as const;

export function canAnalystGoOn({
  moved,
  afterOrderedRun,
}: Pick<Extract<Effect, { kind: "AnalyzeSpending" }>, "moved" | "afterOrderedRun">): boolean {
  return moved === undefined || canGoOnPastForecast({ moved, afterOrderedRun });
}

const OfferedAnswersSchema = z.object({
  properties: z.object({ answer: z.object({ enum: z.array(z.string()) }) }),
});

export function isAnswerOffered(jsonSchemaOfAnswer: unknown, answer: string): boolean {
  const offered = OfferedAnswersSchema.safeParse(jsonSchemaOfAnswer);
  return offered.success && offered.data.properties.answer.enum.includes(answer);
}

export function isGoOnOffered(jsonSchemaOfAnswer: unknown): boolean {
  return isAnswerOffered(jsonSchemaOfAnswer, GO_ON);
}
