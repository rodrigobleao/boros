import { z } from "zod";

const MIN_TROUBLE_FORGET_DAYS = 1;

/**
 * A week: a trouble told every pass is told many times a day, so one not told for a week is told
 * nowhere any more, and a week covers an owner who looks once over a weekend.
 */
const DEFAULT_TROUBLE_FORGET_DAYS = 7;

/** A quarter of a year. A trouble not told for longer says nothing about boros as it is now. */
const MAX_TROUBLE_FORGET_DAYS = 90;

/** The part of the policy that is about the troubles that are kept while they are open. */
export const TroublesSchema = z
  .strictObject({
    /** How many days a trouble stays open with no new telling, when nothing said that it was over. */
    forgetAfterDays: z
      .number()
      .int()
      .min(MIN_TROUBLE_FORGET_DAYS)
      .max(MAX_TROUBLE_FORGET_DAYS)
      .default(DEFAULT_TROUBLE_FORGET_DAYS),
  })
  .readonly();
