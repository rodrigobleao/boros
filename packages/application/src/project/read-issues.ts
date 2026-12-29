import { z } from "zod";

const MIN_ISSUES_READ_PER_DAY = 1;
const DEFAULT_ISSUES_READ_PER_DAY = 40;
const MAX_ISSUES_READ_PER_DAY = 200;

export const ReadIssuesSchema = z
  .strictObject({
    perDay: z
      .number()
      .int()
      .min(MIN_ISSUES_READ_PER_DAY)
      .max(MAX_ISSUES_READ_PER_DAY)
      .default(DEFAULT_ISSUES_READ_PER_DAY),
  })
  .readonly();
