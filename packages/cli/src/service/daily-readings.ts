import { type Application, isReadingOfIssuesUnderWay, takeDailyReading } from "@boros/application";
import { MS_PER_MINUTE } from "@boros/kernel";
import { atAPace, type Paced } from "../shared/readings.ts";
import type { ReadingsInTurn } from "./readings-in-turn.ts";

// why: a reading starts at most this long after its hour, and a look that finds none due is cheap; held by "reads the looks and no log of a stream when no reading is due"
export const DAILY_READING_LOOK_EVERY_MS = 5 * MS_PER_MINUTE;

const TROUBLE_SUBJECT_OF_THE_LOOKS = "the looks for a daily reading that is due";

const NO_STREAM_OPENED = 0;

export class DailyReadings {
  private readonly app: Application;
  private readonly turns: ReadingsInTurn;

  constructor(app: Application, turns: ReadingsInTurn) {
    this.app = app;
    this.turns = turns;
  }

  async takeDueReadings(): Promise<number> {
    await this.turns.takeOfEachProject({
      isOtherUnderWay: (project) => isReadingOfIssuesUnderWay(this.app, project),
      subject: "the daily reading",
      notRead: "The days were not read.",
      take: (project) => takeDailyReading(this.app, project),
    });
    return NO_STREAM_OPENED;
  }

  lookEvery(everyMs: number): Paced {
    return atAPace(this.app.troubles, TROUBLE_SUBJECT_OF_THE_LOOKS, () => this.takeDueReadings(), {
      everyMs,
    });
  }
}
