import { z } from "zod";

/** The most days a report or a summary looks back: ten years, longer than the history of a project is expected to be. */
export const MAX_REPORT_DAYS = 3_650;

/** What a number of days is, in the words a person reads when the one given is wrong. */
export const REPORT_DAYS_RULE = `a number of days is a whole number from 1 to ${MAX_REPORT_DAYS}`;

/**
 * How many of the last days a report or a summary covers, read from text as the API and the command
 * line are given it. The message of the number is the message of each of its checks, and the first
 * check that fails ends the reading, so a wrong number gets the rule said once.
 */
export const ReportDaysSchema = z.coerce
  .number({ error: REPORT_DAYS_RULE })
  .int()
  .positive()
  .max(MAX_REPORT_DAYS);
