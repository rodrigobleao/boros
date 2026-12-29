import {
  type Application,
  type ProjectConfig,
  saidBy,
  takeDailyReading,
  WaitGivenUp,
} from "@boros/application";
import { MS_PER_MINUTE } from "@boros/kernel";
import { atAPace, inTheProject, type Paced } from "../shared/readings.ts";

// why: a reading starts at most this long after its hour, and a look that finds none due is cheap; held by "reads the looks and no log of a stream when no reading is due"
export const DAILY_READING_LOOK_EVERY_MS = 5 * MS_PER_MINUTE;

const TROUBLE_SUBJECT_OF_THE_LOOKS = "the looks for a daily reading that is due";

const NO_STREAM_OPENED = 0;

export class DailyReadings {
  private readonly app: Application;

  constructor(app: Application) {
    this.app = app;
  }

  async takeDueReadings(): Promise<number> {
    for (const project of this.app.projects.all()) {
      const problems = await this.listProblemsOfReading(project);
      if (problems === "wait_given_up") return NO_STREAM_OPENED;
      const wrong = problems.map((problem) => inTheProject(project, problem));
      this.app.troubles.tell(`the daily reading of the project ${project.id}`, wrong);
    }
    return NO_STREAM_OPENED;
  }

  private async listProblemsOfReading(project: ProjectConfig): Promise<readonly string[] | "wait_given_up"> {
    try {
      return (await takeDailyReading(this.app, project)).problems;
    } catch (failure) {
      if (failure instanceof WaitGivenUp) return "wait_given_up";
      return [`The days were not read. ${saidBy(failure)}`];
    }
  }

  lookEvery(everyMs: number): Paced {
    return atAPace(this.app.troubles, TROUBLE_SUBJECT_OF_THE_LOOKS, () => this.takeDueReadings(), {
      everyMs,
    });
  }
}
