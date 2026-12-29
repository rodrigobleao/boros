import { z } from "zod";

const MIN_PROPOSALS_PER_DAY = 1;
const DEFAULT_PROPOSALS_PER_DAY = 1;
const MAX_PROPOSALS_PER_DAY = 6;
const MIN_OWN_STREAMS_OPEN = 1;
const DEFAULT_OWN_STREAMS_OPEN = 1;
const MAX_OWN_STREAMS_OPEN = 4;

const TIME_OF_DAY = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const TIME_OF_DAY_RULE = "The hour of the daily reading is written HH:MM, on a day of 24 hours, as 07:00.";
const DEFAULT_HOUR_OF_READING = "07:00";
const DEFAULT_ZONE_OF_READING = "UTC";

function refuseUnknownTimeZone(zone: string, context: z.core.$RefinementCtx<string>): void {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
  } catch {
    context.addIssue(
      `No time zone is known by the name ${JSON.stringify(zone)}: write one as America/Sao_Paulo or UTC.`,
    );
  }
}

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
  })
  .readonly();
export type Improve = z.infer<typeof ImproveSchema>;
