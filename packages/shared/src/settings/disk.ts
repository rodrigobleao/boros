import { z } from "zod";

/** `disk`: what boros may keep on disk (principle 9); the hourly janitor enforces it. */
export const diskSection = z.object({
  /** boros's whole footprint (worktrees, stores, temp, transcripts, logs), in GB: over it, the oldest go first. */
  budgetGb: z.number().positive(),
  /** A heart log over this many MB is rotated (one previous copy is kept). */
  logMaxMb: z.number().positive(),
  /** Days a system event (one with no card) stays in the event log before the janitor archives and prunes it. */
  systemEventDays: z.number().int().min(1).default(90),
});
