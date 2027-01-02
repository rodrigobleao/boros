import { z } from "zod";
import { CommitIdSchema } from "./plan.ts";
import { RunUsageSchema } from "./run.ts";

export const ChangeReadSchema = z
  .discriminatedUnion("kind", [
    z.object({ kind: z.literal("whole") }),
    z.object({ kind: z.literal("since_approval"), approved: CommitIdSchema }),
    z.object({ kind: z.literal("joined_places") }),
  ])
  .readonly();
export type ChangeRead = z.infer<typeof ChangeReadSchema>;

export const endedReviewFields = {
  round: z.number().int().positive(),
  changeRead: ChangeReadSchema.optional(),
  usage: RunUsageSchema,
};
