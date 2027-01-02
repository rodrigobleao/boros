import {
  type Application,
  type ProjectConfig,
  saidBy,
  subjectThatMayWorkAgain,
  WaitGivenUp,
} from "@boros/application";
import { inTheProject } from "../shared/readings.ts";

type TakenReading = { readonly problems: readonly string[] };

export type ReadingToTake = {
  readonly isOtherUnderWay: (project: ProjectConfig) => Promise<boolean>;
  readonly subject: string;
  readonly notRead: string;
  readonly take: (project: ProjectConfig) => Promise<TakenReading>;
};

function hasBothReadings({ improve, issues }: ProjectConfig): boolean {
  return improve !== undefined && issues?.read !== undefined;
}

export class ReadingsInTurn {
  private readonly app: Application;
  private readonly projectsBeingRead = new Set<string>();

  constructor(app: Application) {
    this.app = app;
  }

  private async takeUnlessOtherIsUnderWay(
    project: ProjectConfig,
    { isOtherUnderWay, take }: ReadingToTake,
  ): Promise<TakenReading | undefined> {
    if (!hasBothReadings(project)) return take(project);
    if (this.projectsBeingRead.has(project.id)) return undefined;
    this.projectsBeingRead.add(project.id);
    try {
      // why: a run outlives the boros that asked it, so the other reading may be under way though this boros took none; held by "do not start while a run of the other, left by a boros that died, is under way: the %s one"
      if (await isOtherUnderWay(project)) return undefined;
      return await take(project);
    } finally {
      this.projectsBeingRead.delete(project.id);
    }
  }

  private async takeOrTellWhyNot(
    project: ProjectConfig,
    reading: ReadingToTake,
  ): Promise<TakenReading | "wait_given_up" | undefined> {
    try {
      return await this.takeUnlessOtherIsUnderWay(project, reading);
    } catch (failure) {
      if (failure instanceof WaitGivenUp) return "wait_given_up";
      return { problems: [`${reading.notRead} ${saidBy(failure)}`] };
    }
  }

  async takeOfEachProject(reading: ReadingToTake): Promise<void> {
    for (const project of this.app.projects.all()) {
      const taken = await this.takeOrTellWhyNot(project, reading);
      if (taken === "wait_given_up" && this.app.closing?.hasBegun()) return;
      if (taken === undefined || taken === "wait_given_up") continue;
      const wrong = taken.problems.map((problem) => inTheProject(project, problem));
      const subject = subjectThatMayWorkAgain(`${reading.subject} of the project ${project.id}`);
      this.app.troubles.tell(subject, wrong);
    }
  }
}
