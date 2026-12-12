import { z } from "zod";

/**
 * Health contract of `GET /api/health`, read by the out-of-band watchdog (ADR 0041). The watchdog runs from an older
 * pinned copy of boros: within version 1 only add fields (readers ignore unknown ones), never change or remove one.
 */
export const HEALTH_CONTRACT_VERSION = 1;

export const HealthReport = z.object({
  contract: z.literal(HEALTH_CONTRACT_VERSION),
  heart: z.object({
    /** The release tag the heart booted on (without `v`), or the package version outside a release. */
    version: z.string().min(1),
    /** The commit the heart booted from; null when git could not say. */
    commit: z.string().nullable(),
  }),
  /** Seconds since the heart's process started. */
  uptimeSeconds: z.number().int().nonnegative(),
  /** When the control loop last completed its scheduling; null before the first tick. */
  lastTickAt: z.iso.datetime().nullable(),
  database: z.object({
    /** Whether a real write to the state database succeeded just now. */
    writable: z.boolean(),
    error: z.string().nullable(),
  }),
  update: z.object({
    /** `updating`: a self-update is due or under way; ticks may pause and the heart will restart. */
    state: z.enum(["idle", "updating"]),
    /** While running work drains, when it is checkpointed so the restart goes ahead. */
    drainDeadline: z.iso.datetime().nullable(),
    /**
     * A version boros refused to run (kv `update.blocked`: it did not install, load or build, or it was rolled back),
     * while the heart keeps running an older one (HEART-159); null when none is. Absent from older hearts.
     */
    blocked: z
      .object({
        /** The refused version: its tag, or its short commit. */
        name: z.string().min(1),
        commit: z.string().min(1),
        /** The version the heart keeps running; null when unknown. */
        running: z.string().nullable(),
        /** The step that failed, in one line; null when unknown. */
        why: z.string().nullable(),
        since: z.iso.datetime().nullable(),
      })
      .nullable()
      .optional(),
  }),
  /** Cards running work that a restart would interrupt (not those awaiting approval). */
  runningCards: z.number().int().nonnegative(),
  /**
   * The step of the control loop's tick under way the longest, and since when (FIX-240); null while no tick runs.
   * Absent from hearts older than FIX-240.
   */
  tick: z
    .object({
      step: z.string().min(1),
      since: z.iso.datetime(),
      seconds: z.number().int().nonnegative(),
    })
    .nullable()
    .optional(),
});
export type HealthReport = z.infer<typeof HealthReport>;
