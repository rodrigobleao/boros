import {
  MAX_DIAGNOSIS_ADVICE_CHARS,
  MAX_DIAGNOSIS_CAUSE_CHARS,
  MAX_DIAGNOSIS_EVIDENCE_CHARS,
} from "@boros/kernel";
import { z } from "zod";
import { PART_OF_BOROS_JSON_SCHEMA, PartOfBorosAnswerSchema } from "../agent/part-of-boros-answer.ts";

/**
 * What whoever is asked why a step keeps failing answers. It is read leniently and cut to the sizes
 * of a diagnosis afterwards: a cause that was found must not be lost for being told at length.
 */
export const DiagnosisAnswerSchema = z.object({
  cause: z.string().min(1),
  evidence: z.string().min(1),
  advice: z.string().min(1),
  partOfBoros: PartOfBorosAnswerSchema,
});
export type DiagnosisAnswer = z.infer<typeof DiagnosisAnswerSchema>;

/**
 * The same answer as a JSON Schema, for runtimes that hold the model to one. Each part says the
 * size it is kept to: a part that is longer is cut, and a cause cut in the middle of a sentence
 * says less than a shorter one.
 */
export const DIAGNOSIS_JSON_SCHEMA = {
  type: "object",
  properties: {
    cause: {
      type: "string",
      description: `Why the step keeps failing, in a sentence or two. At most ${MAX_DIAGNOSIS_CAUSE_CHARS} characters`,
    },
    evidence: {
      type: "string",
      description: `What shows it: the lines you read, or a command you ran and the end of what it printed. At most ${MAX_DIAGNOSIS_EVIDENCE_CHARS} characters`,
    },
    advice: {
      type: "string",
      description: `What whoever tries the step next should do differently, in a few sentences. At most ${MAX_DIAGNOSIS_ADVICE_CHARS} characters`,
    },
    partOfBoros: PART_OF_BOROS_JSON_SCHEMA,
  },
  required: ["cause", "evidence", "advice"],
  additionalProperties: false,
} as const;
