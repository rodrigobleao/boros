import { CommitIdSchema, InstantSchema, ParkReasonSchema, StreamIdSchema } from "@boros/kernel";
import { z } from "zod";
import { IssueAskedSchema } from "./issue-answer.ts";

const fieldsOfEveryWait = { key: z.string(), since: InstantSchema };

export const WaitingForOwnerSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("authorization"),
    ...fieldsOfEveryWait,
    stream: StreamIdSchema,
    commit: CommitIdSchema,
  }),
  z.object({
    kind: z.literal("parked"),
    ...fieldsOfEveryWait,
    stream: StreamIdSchema,
    reason: ParkReasonSchema,
  }),
  z.object({
    kind: z.literal("decision"),
    ...fieldsOfEveryWait,
    issue: IssueAskedSchema.pick({ number: true, page: true }),
  }),
  z.object({ kind: z.literal("update_refused"), ...fieldsOfEveryWait, commit: CommitIdSchema }),
  z.object({ kind: z.literal("queue_stopped"), ...fieldsOfEveryWait }),
]);
export type WaitingForOwner = z.infer<typeof WaitingForOwnerSchema>;
