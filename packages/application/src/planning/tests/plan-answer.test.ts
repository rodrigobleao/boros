import { MAX_INSTRUCTIONS_CHARS, MAX_STEPS, MAX_TITLE_CHARS } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { PLAN_JSON_SCHEMA, PlanAnswerSchema } from "../plan-answer.ts";

const step = { title: "Add the model", instructions: "Keep the price in cents." };

describe("the answer of a planner", () => {
  it("is asked for as steps with a title and instructions, and what was taken for granted", () => {
    expect(PLAN_JSON_SCHEMA).toEqual({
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
                description:
                  "What the step delivers, in a few words. It becomes the first line of its commit.",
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
          description:
            "What you took for granted where the request did not say. Empty when it said everything.",
          items: { type: "string" },
        },
      },
      required: ["steps", "assumptions"],
      additionalProperties: false,
    });
  });

  it("is read past the limits of a plan, which it is fitted to afterwards, and takes nothing for granted unless it says so", () => {
    const long = {
      title: "t".repeat(MAX_TITLE_CHARS + 1),
      instructions: "i".repeat(MAX_INSTRUCTIONS_CHARS + 1),
    };
    const steps = Array.from({ length: MAX_STEPS + 1 }, () => long);

    expect(PlanAnswerSchema.parse({ steps })).toEqual({ steps, assumptions: [] });
    expect(PlanAnswerSchema.parse({ steps: [step], assumptions: ["Prices are in cents."] })).toEqual({
      steps: [step],
      assumptions: ["Prices are in cents."],
    });
  });

  it.each([
    ["no step", { steps: [], assumptions: [] }],
    ["a step with no title", { steps: [{ ...step, title: "" }], assumptions: [] }],
    ["a step with no instructions", { steps: [{ ...step, instructions: "" }], assumptions: [] }],
    ["an empty assumption", { steps: [step], assumptions: [""] }],
  ])("is refused with %s", (_what, answer) => {
    expect(PlanAnswerSchema.safeParse(answer).success).toBe(false);
  });
});
