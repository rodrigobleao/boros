import { type Application, propose, saidBy } from "@boros/application";
import { MINUTES_PER_HOUR, MS_PER_MINUTE } from "@boros/kernel";
import { atAPace, inTheProject, type Paced } from "../shared/readings.ts";

/**
 * How often boros looks at the work of its projects while it serves, to propose what to improve. A
 * look that has nothing new to ask reads the log and no more, so an hour is not about what it
 * costs: it is how soon the next request follows one that reached the trunk.
 */
export const PROPOSING_EVERY_MS = MINUTES_PER_HOUR * MS_PER_MINUTE;

/** What the trouble of a look that failed outright is about: the looks, whatever the project. */
const THE_PROPOSALS = "the proposals of boros";

/**
 * The looks of one boros at the work of its projects, in which it asks work of them by itself. A
 * look that goes wrong stops nothing and parks nothing: what went wrong, and each proposal that
 * was dropped, is told as a trouble, and the next look tries again.
 */
export class Proposals {
  private readonly app: Application;

  constructor(app: Application) {
    this.app = app;
  }

  /** Looks at every project, once. Answers how many streams boros opened for itself. */
  async propose(): Promise<number> {
    let opened = 0;
    for (const project of this.app.projects.all()) {
      // A proposer that could not be asked is one more thing that went wrong with this project.
      const proposed = await propose(this.app, project).catch((failure: unknown) => ({
        opened: [],
        problems: [`No proposal was made. ${saidBy(failure)}`],
      }));
      opened += proposed.opened.length;
      const wrong = proposed.problems.map((problem) => inTheProject(project, problem));
      this.app.troubles.tell(`what boros proposes for the project ${project.id}`, wrong);
    }
    return opened;
  }

  /** Looks now, and again each time so long has passed since the last look ended, until it is stopped. */
  every(everyMs: number, onOpened: () => void): Paced {
    return atAPace(this.app.troubles, THE_PROPOSALS, () => this.propose(), { everyMs, onOpened });
  }
}
