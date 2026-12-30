import { type DailyReading, takeDailyReading } from "../improve/daily-reading.ts";
import type { Application } from "../ports.ts";
import type { ProjectConfig } from "../project/project.ts";
import { listReadingsUnderWay } from "../rounds/rounds-of-asking.ts";
import { isRunOfWeek, type ReaderOfWeeks, takeWeeklyReading } from "./weekly-reading.ts";

const NOTHING_TAKEN: DailyReading = { problems: [] };

type ReaderOfDaysAndWeeks = ReaderOfWeeks & Pick<Application, "underWay">;

export async function takeReadingsDue(
  app: ReaderOfDaysAndWeeks,
  project: ProjectConfig,
): Promise<DailyReading> {
  const { improve } = project;
  if (improve?.weekly === undefined) return takeDailyReading(app, project);
  // why: a run outlives the boros that asked it, so the run of one may be under way when the other is due; held by "does not start the %s one while a run of the other, left by a boros that died, is under way"
  const isWeekUnderWay = (await listReadingsUnderWay(app, project)).some(isRunOfWeek);
  const daily = isWeekUnderWay ? NOTHING_TAKEN : await takeDailyReading(app, project);
  const isOtherUnderWay = (await listReadingsUnderWay(app, project)).some((run) => !isRunOfWeek(run));
  const weekly = isOtherUnderWay
    ? NOTHING_TAKEN
    : await takeWeeklyReading(app, project, improve, improve.weekly);
  return { problems: [...daily.problems, ...weekly.problems] };
}
