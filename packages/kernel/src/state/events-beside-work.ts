import { z } from "zod";
import { CommitIdSchema, GateNameSchema, PurposeReachingRemoteSchema } from "../plan/plan.ts";
import { type EffectId, EffectIdSchema, StreamIdSchema } from "../shared/ids.ts";
import type { StreamEvent } from "./events.ts";

export const ChecksSentSchema = z.object({
  purpose: PurposeReachingRemoteSchema,
  commit: CommitIdSchema,
  round: EffectIdSchema,
});

export const ChecksToldStuckSchema = z.object({
  ...ChecksSentSchema.shape,
  stuckJobs: z.array(GateNameSchema).min(1),
  jobsWaiting: z.number().int().positive(),
  jobsRunning: z.number().int().nonnegative(),
});

export const StuckChecksWentOnSchema = ChecksSentSchema.pick({ purpose: true, round: true });

export const remoteChecksEventSchemas = [
  z.object({ type: z.literal("ChecksSent"), ...ChecksSentSchema.shape }),
  z.object({ type: z.literal("ChecksToldStuck"), ...ChecksToldStuckSchema.shape }),
  z.object({ type: z.literal("StuckChecksWentOn"), ...StuckChecksWentOnSchema.shape }),
] as const;

export type RemoteChecksEvent = z.infer<(typeof remoteChecksEventSchemas)[number]>;

export function isEventOfRemoteChecks(event: StreamEvent): event is RemoteChecksEvent {
  return (
    event.type === "ChecksSent" || event.type === "ChecksToldStuck" || event.type === "StuckChecksWentOn"
  );
}

export type JobsToldStuck = Pick<
  z.infer<typeof ChecksToldStuckSchema>,
  "stuckJobs" | "jobsWaiting" | "jobsRunning"
>;

export function findJobsToldStuckInRound(
  history: readonly { readonly body: StreamEvent }[],
  round: EffectId,
): JobsToldStuck | undefined {
  return history.reduce<JobsToldStuck | undefined>((known, { body }) => {
    if (body.type !== "ChecksToldStuck" && body.type !== "StuckChecksWentOn") return known;
    if (body.round !== round) return known;
    if (body.type === "StuckChecksWentOn") return undefined;
    const { stuckJobs, jobsWaiting, jobsRunning } = body;
    return {
      stuckJobs: [...new Set([...(known?.stuckJobs ?? []), ...stuckJobs])],
      jobsWaiting,
      jobsRunning,
    };
  }, undefined);
}

export const steeringBesideWorkSchemas = [
  z.object({ type: z.literal("AfterReplaced"), replaced: StreamIdSchema, replacement: StreamIdSchema }),
  z.object({ type: z.literal("UrgencySaid") }),
  z.object({ type: z.literal("UrgencyTakenBack") }),
] as const;
