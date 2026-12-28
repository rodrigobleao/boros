import { z } from "zod";
import {
  PART_OF_BOROS_NAMED_BY_RUN_JSON_SCHEMA,
  PartOfBorosAnswerSchema,
} from "../agent/part-of-boros-answer.ts";
import { MAX_ENDING_CHARS } from "../agent/run-contract.ts";

const RUN_VERDICT_STATUSES = ["done", "blocked", "out_of_reach", "outside"] as const;

export const RunVerdictSchema = z.object({
  status: z.enum(RUN_VERDICT_STATUSES),
  summary: z.string().min(1).max(MAX_ENDING_CHARS),
  partOfBoros: PartOfBorosAnswerSchema,
});
export type RunVerdict = z.infer<typeof RunVerdictSchema>;

export const RUN_VERDICT_JSON_SCHEMA = {
  type: "object",
  properties: {
    status: {
      type: "string",
      enum: RUN_VERDICT_STATUSES,
      description:
        "done when the work of the step is complete and the checks you could run pass. A check you cannot run here is run for you elsewhere: it does not make you blocked, out_of_reach or outside, you finish the work as done, and you name it in your summary. out_of_reach when the only work left in the step is outside what you may change, such as the commit message, the branch or the merge, and your summary says which work that is. blocked only when the work itself cannot be done. outside only when what stops the work is a fault that no change in this folder can mend, in boros, the machine or the setup: your summary says what it is and what shows it",
    },
    summary: {
      type: "string",
      description:
        "What you did or what stops you; each check you could not run here; each thing the step asks that you did not do; the reading you took where the step left a choice; and what you saw outside the step and left alone",
    },
    partOfBoros: PART_OF_BOROS_NAMED_BY_RUN_JSON_SCHEMA,
  },
  required: ["status", "summary"],
  additionalProperties: false,
} as const;
