import { z } from "zod";

/**
 * `spend`: the spend-rate alarm (HEART-168). When sessions that are not fangs raise the session (5-hour) window more
 * than `windowPct` points within `minutes`, or one of their roles spends more than `roleUsdPerHour` USD in an hour for
 * each card under way (at least one; FIX-255), boros raises one time-sensitive heart.problem, pauses background
 * sessions (never what a card under way needs to finish; running ones finish) and wakes the head; spend still rising
 * during the pause holds new card starts too. The pause lifts by itself after `coolMinutes`, unless `keep` is on. Defaulted, so an older
 * settings file still loads.
 */
export const spendSection = z
  .object({
    alarm: z
      .object({
        windowPct: z.number().positive().default(10),
        minutes: z.number().positive().default(15),
        roleUsdPerHour: z.number().positive().default(15),
        coolMinutes: z.number().min(0).default(30),
        keep: z.boolean().default(false),
      })
      .default({ windowPct: 10, minutes: 15, roleUsdPerHour: 15, coolMinutes: 30, keep: false }),
  })
  .default({ alarm: { windowPct: 10, minutes: 15, roleUsdPerHour: 15, coolMinutes: 30, keep: false } });
