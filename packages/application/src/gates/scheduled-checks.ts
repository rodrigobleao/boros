import type { Instant } from "@boros/kernel";
import { z } from "zod";

export const WHY_CHECK_DID_NOT_RUN = ["no_machine", "cancelled"] as const;

const name = z.string();

export const ScheduledCheckSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("passed"), name }),
  z.object({ kind: z.literal("refused"), name }),
  z.object({ kind: z.literal("did_not_run"), name, why: z.enum(WHY_CHECK_DID_NOT_RUN) }),
  z.object({ kind: z.literal("not_ended"), name }),
  z.object({ kind: z.literal("not_found"), name }),
]);
export type ScheduledCheck = z.infer<typeof ScheduledCheckSchema>;

export type ScheduleAskedAbout = {
  readonly names: readonly string[];
  readonly since: Instant;
  readonly until: Instant;
};
