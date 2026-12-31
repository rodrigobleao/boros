import { z } from "zod";
import { CommitIdSchema, PurposeReachingRemoteSchema } from "../plan/plan.ts";
import { EffectIdSchema, StreamIdSchema } from "../shared/ids.ts";

export const ChecksSentSchema = z.object({
  purpose: PurposeReachingRemoteSchema,
  commit: CommitIdSchema,
  round: EffectIdSchema,
});

export const steeringBesideWorkSchemas = [
  z.object({ type: z.literal("AfterReplaced"), replaced: StreamIdSchema, replacement: StreamIdSchema }),
  z.object({ type: z.literal("UrgencySaid") }),
  z.object({ type: z.literal("UrgencyTakenBack") }),
] as const;
