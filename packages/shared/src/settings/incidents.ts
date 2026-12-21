import { z } from "zod";

/**
 * The operator's wake-up on incidents (HEART-130, ADR 0043, 0087). `enabled: false` stops every wake-up, like the kill
 * switch and an open breaker do for their projects. Off by default (ADR 0087 part 7: a new agent acts only once the
 * user turns it on). ADR 0043 names this setting `operator.enabled`; it lives at `incidents.operator.enabled`. Its
 * shadow mode (boros#1454) and its budget (boros#1455) come with sibling cards. Defaulted, so a settings file from
 * before the operator loads.
 */
export const incidentOperator = z
  .object({
    /** Whether an opened incident of a non-mechanical type wakes the operator. */
    enabled: z.boolean().default(false),
  })
  .default({ enabled: false });
export type IncidentOperator = z.infer<typeof incidentOperator>;

/**
 * `incidents` (HEART-98): an incident opened from a detector's signal is resolved only once its detector has stayed
 * quiet for `quietMinutes`. Defaulted, so a settings file from before incidents still loads.
 */
export const incidentsSection = z
  .object({
    quietMinutes: z.number().min(0),
    operator: incidentOperator,
  })
  .default({ quietMinutes: 30, operator: { enabled: false } });
