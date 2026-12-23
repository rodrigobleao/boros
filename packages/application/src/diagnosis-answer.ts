import { z } from "zod";

/**
 * What whoever is asked why a step keeps failing answers. It is read leniently and cut to the sizes
 * of a diagnosis afterwards: a cause that was found must not be lost for being told at length.
 */
export const DiagnosisAnswerSchema = z.object({
  cause: z.string().min(1),
  evidence: z.string().min(1),
  advice: z.string().min(1),
});
export type DiagnosisAnswer = z.infer<typeof DiagnosisAnswerSchema>;

/** The same answer as a JSON Schema, for runtimes that hold the model to one. */
export const DIAGNOSIS_JSON_SCHEMA = {
  type: "object",
  properties: {
    cause: {
      type: "string",
      description: "Why the step keeps failing, in a sentence or two",
    },
    evidence: {
      type: "string",
      description: "What shows it: the lines you read, or a command you ran and the end of what it printed",
    },
    advice: {
      type: "string",
      description: "What whoever tries the step next should do differently, in a few sentences",
    },
  },
  required: ["cause", "evidence", "advice"],
  additionalProperties: false,
} as const;
