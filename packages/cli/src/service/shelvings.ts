import { type Application, saidBy, shelveParked, subjectThatMayWorkAgain } from "@boros/application";
import { type Instant, InstantSchema, MINUTES_PER_HOUR, MS_PER_MINUTE } from "@boros/kernel";
import { inTheProject } from "../shared/readings.ts";

/**
 * How often a boros that serves looks for workspaces to shelve. A folder is kept for days, so an
 * hour is no more than how late one is given back, and a pass that finds none due reads the log
 * and asks what is under way.
 */
export const SHELVING_EVERY_MS = MINUTES_PER_HOUR * MS_PER_MINUTE;

/**
 * The passes of one boros over its projects, in which the streams that stopped for long give back
 * the folders of their workspaces. A pass is made in the idle moment of the work, when no effect is
 * carried out, so that no workspace is shelved while an order works in it. One that goes wrong
 * stops nothing: what kept a workspace in its folder is told as a trouble, and the next pass tries
 * again.
 */
export class Shelvings {
  private readonly app: Application;
  private readonly everyMs: number;
  /** The instant from which the next pass is due. Nothing before the first one, which is due at once. */
  private due: Instant | undefined;

  constructor(app: Application, everyMs: number = SHELVING_EVERY_MS) {
    this.app = app;
    this.everyMs = everyMs;
  }

  /** Shelves what is due in every project, once. */
  async shelve(): Promise<void> {
    for (const project of this.app.projects.all()) {
      // A log that could not be read is one more thing that kept the workspaces of this project in their folders.
      const pass = await shelveParked(this.app, project).catch((failure: unknown) => ({
        problems: [`No workspace was shelved. ${saidBy(failure)}`],
      }));
      const wrong = pass.problems.map((problem) => inTheProject(project, problem));
      const subject = subjectThatMayWorkAgain(`the workspaces of the project ${project.id}`);
      this.app.troubles.tell(subject, wrong);
    }
  }

  /**
   * The idle moment of a boros that serves: a pass, unless the last one began less than the pace
   * ago. Answers the instant from which the next pass is due, for the work to wake by then.
   */
  async whenIdle(): Promise<Instant> {
    const now = this.app.clock.now();
    if (this.due !== undefined && now < this.due) return this.due;
    this.due = InstantSchema.parse(now + this.everyMs);
    await this.shelve();
    return this.due;
  }
}
