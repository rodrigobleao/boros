import { z } from "zod";

/**
 * `sessions`: the session start limiter (HEART-167). Every new agent session is admitted through it. At most
 * `startsPerMinute` sessions start in any minute, and at most `maxConcurrent` sessions that are not fangs work at once
 * (fangs keep `scheduler.maxAgents`); the rest wait in a queue by priority, never dropped. Defaulted, so an older
 * settings file still loads.
 */
export const sessionsSection = z
  .object({
    startsPerMinute: z.number().int().min(1).default(6),
    maxConcurrent: z.number().int().min(1).default(4),
  })
  .default({ startsPerMinute: 6, maxConcurrent: 4 });
