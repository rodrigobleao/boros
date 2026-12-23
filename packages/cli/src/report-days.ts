import { REPORT_DAYS_RULE, ReportDaysSchema } from "@boros/application";
import { EXIT_USAGE } from "./constants.ts";

/**
 * Carries out a report or a summary over the days that `--days` names, all of them when it names none,
 * read by the rule of the API. When they are wrong it says so in the words of the API, and does nothing.
 */
export function overReportDays(
  written: string | undefined,
  then: (days: number | undefined) => Promise<number>,
): Promise<number> {
  if (written === undefined) return then(undefined);
  const parsed = ReportDaysSchema.safeParse(written);
  if (parsed.success) return then(parsed.data);
  process.stderr.write(`boros: days: ${REPORT_DAYS_RULE}\n`);
  return Promise.resolve(EXIT_USAGE);
}
