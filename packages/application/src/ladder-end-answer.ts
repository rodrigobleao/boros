import { MAX_SUMMARY_CHARS } from "@boros/kernel";
import { z } from "zod";
import { isAnswerOffered, ReasonSchema } from "./analyst-answer.ts";

const STOP = "stop";

export const LadderEndAnswerSchema = z.object({
  answer: z.enum(["go_on", "replan", STOP]),
  why: ReasonSchema,
});
export type LadderEndAnswer = z.infer<typeof LadderEndAnswerSchema>;

const WHAT_REPLAN_AND_STOP_DO =
  "replan: the step that the work is at and every step after it get a new plan, which is refused when every step is done. stop: the work stops here for a person, and what was done is kept";

const WHY_OF_REPLAN_AND_STOP = `With replan, why the rest needs a new plan, in one sentence: it is what the planner will read. With stop, the reason the work stops, in one sentence: it is what a person will read. At most ${MAX_SUMMARY_CHARS} characters`;

export const LADDER_END_JSON_SCHEMA = {
  type: "object",
  properties: {
    answer: {
      type: "string",
      enum: ["go_on", "replan", STOP],
      description: `go_on: the step gets its attempts anew, and the work goes on as it is planned. ${WHAT_REPLAN_AND_STOP_DO}`,
    },
    why: {
      type: "string",
      description: `With go_on, why more tries can pass where these did not, in a sentence or two. ${WHY_OF_REPLAN_AND_STOP}`,
    },
  },
  required: ["answer", "why"],
  additionalProperties: false,
} as const;

export const LADDER_END_JSON_SCHEMA_WITHOUT_GO_ON = {
  type: "object",
  properties: {
    answer: { type: "string", enum: ["replan", STOP], description: WHAT_REPLAN_AND_STOP_DO },
    why: { type: "string", description: WHY_OF_REPLAN_AND_STOP },
  },
  required: ["answer", "why"],
  additionalProperties: false,
} as const;

export function isStopOffered(jsonSchemaOfAnswer: unknown): boolean {
  return isAnswerOffered(jsonSchemaOfAnswer, STOP);
}
