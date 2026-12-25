import { z } from "zod";

const MIN_TROUBLE_FORGET_DAYS = 1;

const DEFAULT_TROUBLE_FORGET_DAYS = 7;

const MAX_TROUBLE_FORGET_DAYS = 90;

export const TroublesSchema = z
  .strictObject({
    forgetAfterDays: z
      .number()
      .int()
      .min(MIN_TROUBLE_FORGET_DAYS)
      .max(MAX_TROUBLE_FORGET_DAYS)
      .default(DEFAULT_TROUBLE_FORGET_DAYS),
  })
  .readonly();
