import { type Application, isDailyReadingUnderWay, readOpenIssues } from "@boros/application";
import { MS_PER_MINUTE } from "@boros/kernel";
import { atAPace, type Paced } from "../shared/readings.ts";
import type { ReadingsInTurn } from "./readings-in-turn.ts";

// why: a look that finds the issues of the day read asks the forge nothing, so it may come often; held by "asks the forge nothing once the issues of the day are read"
export const ISSUES_LOOK_EVERY_MS = 5 * MS_PER_MINUTE;

const TROUBLE_SUBJECT_OF_THE_LOOKS = "the looks for open issues to read";

const NO_STREAM_OPENED = 0;

export class IssueReadings {
  private readonly app: Application;
  private readonly turns: ReadingsInTurn;

  constructor(app: Application, turns: ReadingsInTurn) {
    this.app = app;
    this.turns = turns;
  }

  async readDueIssues(): Promise<number> {
    await this.turns.takeOfEachProject({
      isOtherUnderWay: (project) => isDailyReadingUnderWay(this.app, project),
      subject: "the reading of the open issues",
      notRead: "The open issues were not read.",
      take: (project) => readOpenIssues(this.app, project),
    });
    return NO_STREAM_OPENED;
  }

  lookEvery(everyMs: number): Paced {
    return atAPace(this.app.troubles, TROUBLE_SUBJECT_OF_THE_LOOKS, () => this.readDueIssues(), { everyMs });
  }
}
