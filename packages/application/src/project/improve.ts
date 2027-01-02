import { GateNameSchema } from "@boros/kernel";
import { z } from "zod";

const MIN_PROPOSALS_PER_DAY = 1;
const DEFAULT_PROPOSALS_PER_DAY = 1;
const MAX_PROPOSALS_PER_DAY = 6;
const MIN_OWN_STREAMS_OPEN = 1;
const DEFAULT_OWN_STREAMS_OPEN = 1;
const MAX_OWN_STREAMS_OPEN = 4;
export const MAX_CHECKS_OF_WEEK = 20;

const TIME_OF_DAY = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const TIME_OF_DAY_RULE = "The hour of the daily reading is written HH:MM, on a day of 24 hours, as 07:00.";
const TIME_OF_DAY_OF_WEEK_RULE =
  "The hour of the weekly reading is written HH:MM, on a day of 24 hours, as 07:00.";
const DEFAULT_HOUR_OF_READING = "07:00";
const DEFAULT_ZONE_OF_READING = "UTC";

export const DAYS_OF_WEEK = [
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday",
] as const;
export type DayOfWeek = (typeof DAYS_OF_WEEK)[number];
const DEFAULT_DAY_OF_WEEKLY_READING: DayOfWeek = "monday";

function refuseUnknownTimeZone(zone: string, context: z.core.$RefinementCtx<string>): void {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
  } catch {
    context.addIssue(
      `No time zone is known by the name ${JSON.stringify(zone)}: write one as America/Sao_Paulo or UTC.`,
    );
  }
}

const WeeklySchema = z
  .strictObject({
    day: z.enum(DAYS_OF_WEEK).default(DEFAULT_DAY_OF_WEEKLY_READING),
    at: z.string().regex(TIME_OF_DAY, TIME_OF_DAY_OF_WEEK_RULE).optional(),
    checks: z.array(GateNameSchema).min(1).max(MAX_CHECKS_OF_WEEK).optional(),
  })
  .readonly();

export const ImproveSchema = z
  .strictObject({
    // why: a project file written before the daily reading says these two, and they bind nothing any more; held by "is read at the default hour when its file says only perDay and open, which bind nothing"
    perDay: z
      .number()
      .int()
      .min(MIN_PROPOSALS_PER_DAY)
      .max(MAX_PROPOSALS_PER_DAY)
      .default(DEFAULT_PROPOSALS_PER_DAY),
    open: z
      .number()
      .int()
      .min(MIN_OWN_STREAMS_OPEN)
      .max(MAX_OWN_STREAMS_OPEN)
      .default(DEFAULT_OWN_STREAMS_OPEN),
    at: z.string().regex(TIME_OF_DAY, TIME_OF_DAY_RULE).default(DEFAULT_HOUR_OF_READING),
    zone: z.string().superRefine(refuseUnknownTimeZone).default(DEFAULT_ZONE_OF_READING),
    weekly: WeeklySchema.optional(),
  })
  .readonly();
export type Improve = z.infer<typeof ImproveSchema>;
