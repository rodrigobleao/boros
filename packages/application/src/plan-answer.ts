import { z } from "zod";

export const PlanAnswerSchema = z.object({
  steps: z.array(z.object({ title: z.string().min(1), instructions: z.string().min(1) })).min(1),
  assumptions: z.array(z.string().min(1)).default([]),
});
export type PlanAnswer = z.infer<typeof PlanAnswerSchema>;

export const PLAN_JSON_SCHEMA = {
  type: "object",
  properties: {
    steps: {
      type: "array",
      description: "The steps, in the order they are carried out. One step when the work is small.",
      items: {
        type: "object",
        properties: {
          title: {
            type: "string",
            description: "What the step delivers, in a few words. It becomes the first line of its commit.",
          },
          instructions: {
            type: "string",
            description:
              "What has to be true when the step is done, and why, for an engineer who is shown the request and this step, and none of the other steps",
          },
        },
        required: ["title", "instructions"],
        additionalProperties: false,
      },
    },
    assumptions: {
      type: "array",
      description: "What you took for granted where the request did not say. Empty when it said everything.",
      items: { type: "string" },
    },
  },
  required: ["steps", "assumptions"],
  additionalProperties: false,
} as const;
