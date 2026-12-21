import { z } from "zod";
import { EventName, NotificationLevel, Period, Weekday } from "./common";
import { time } from "./fields";

export const ScheduleRule = z.object({
  days: z.array(Weekday).min(1),
  from: time,
  to: time,
  period: Period,
});
export type ScheduleRule = z.infer<typeof ScheduleRule>;

/** `notifications`: the periods of the week, how loud each event is and when the digest goes out. */
export const notificationsSection = z.object({
  defaultPeriod: Period,
  schedule: z.array(ScheduleRule),
  events: z.record(EventName, NotificationLevel),
  /** When each project's daily digest is sent (local HH:MM); null: when the sleep period ends. */
  digestAt: time.nullable(),
  /** Days an open routine digest item (merged, action, note) stays before boros acknowledges it as expired. */
  routineExpiryDays: z.number().int().min(1).default(7),
  /** Minutes without a message or a visit from the user after which they count as away and the next one gets a briefing. */
  absenceMinutes: z.number().int().min(1).default(120),
});
