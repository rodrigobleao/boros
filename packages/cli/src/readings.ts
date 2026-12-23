import { type Application, saidBy, takeIn } from "@boros/application";
import { MS_PER_MINUTE } from "@boros/kernel";

/**
 * How often the places where work is asked are read while boros serves. Whoever asks waits a
 * minute at most, and GitHub is asked sixty times an hour, of the five thousand that it allows.
 */
export const READING_EVERY_MS = MS_PER_MINUTE;

/** What the trouble of a reading that failed outright is about: the readings, whatever the project. */
const THE_READINGS = "the readings of what is asked";

/**
 * The readings of the places where work is asked of the projects of one boros. A reading takes in
 * what waits there. One that fails stops nothing and parks nothing: what went wrong is told as a
 * trouble, which is said once for as long as it stays wrong, and the next reading tries again.
 */
export class Readings {
  private readonly app: Application;

  constructor(app: Application) {
    this.app = app;
  }

  /** Reads what is asked of every project, once. Answers how many streams that opened. */
  async read(): Promise<number> {
    let opened = 0;
    for (const project of this.app.projects.all()) {
      const intake = await takeIn(this.app, project);
      opened += intake.opened.length;
      const wrong = intake.problems.map((problem) => `${project.id}: ${problem}`);
      this.app.troubles.tell(`what is asked of the project ${project.id}`, wrong);
    }
    return opened;
  }

  /**
   * Reads now, and again each time so long has passed since the last reading ended: one reading at
   * a time, until it is stopped. `onOpened` is told when a reading opened streams, so that the
   * work on them starts.
   */
  every(everyMs: number, onOpened: () => void): { stop(): void } {
    let timer: NodeJS.Timeout | undefined;
    let stopped = false;
    const round = async (): Promise<void> => {
      const wrong: string[] = [];
      const opened = await this.read().catch((failure: unknown) => {
        wrong.push(saidBy(failure));
        return 0;
      });
      if (stopped) return;
      this.app.troubles.tell(THE_READINGS, wrong);
      if (opened > 0) onOpened();
      timer = setTimeout(() => void round(), everyMs);
    };
    void round();
    return {
      stop: () => {
        stopped = true;
        clearTimeout(timer);
      },
    };
  }
}
