import { type Application, saidBy, subjectThatMayWorkAgain, type Troubles, takeIn } from "@boros/application";
import { MS_PER_MINUTE, timerDelayMs } from "@boros/kernel";

/**
 * How often the places where work is asked are read while boros serves. Whoever asks waits a
 * minute at most, and GitHub is asked sixty times an hour, of the five thousand that it allows.
 */
export const READING_EVERY_MS = MS_PER_MINUTE;

/** What the trouble of a reading that failed outright is about: the readings, whatever the project. */
const THE_READINGS = "the readings of what is asked";

/**
 * A problem of one project, as it is told: the project is named inside the sentence. A bare
 * `<id>: ` before it would read as the name of the program, and the id of a project may be boros.
 */
export function inTheProject(project: { readonly id: string }, problem: string): string {
  return `In the project ${project.id}: ${problem}`;
}

/**
 * How often a round comes, and who is told when one opened streams, so that the work on them starts.
 * Rounds that never open a stream tell no one.
 */
export type Pace = { readonly everyMs: number; readonly onOpened?: () => void };

/**
 * Rounds that come at a pace. `stop` ends the pace at once, and answers a promise that settles once
 * the round under way has ended, or at once when none is: after that, no round runs and no timer is left.
 */
export type Paced = { stop(): Promise<void> };

/**
 * Does a round now, and again each time so long has passed since the last one ended: one round at
 * a time, until it is stopped. A round answers how many streams it opened. One that fails outright
 * stops nothing: what it said is told as a trouble of `about`, and the next round comes all the same.
 */
export function atAPace(
  troubles: Troubles,
  about: string,
  once: () => Promise<number>,
  { everyMs, onOpened }: Pace,
): Paced {
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;
  // The last round that started: once it has ended, a stopped pace does nothing more.
  let last: Promise<void>;
  const startNextRound = (): void => {
    last = round();
  };
  const round = async (): Promise<void> => {
    const wrong: string[] = [];
    const opened = await once().catch((failure: unknown) => {
      wrong.push(saidBy(failure));
      return 0;
    });
    if (stopped) return;
    troubles.tell(subjectThatMayWorkAgain(about), wrong);
    if (opened > 0) onOpened?.();
    timer = setTimeout(startNextRound, timerDelayMs(everyMs));
  };
  startNextRound();
  return {
    stop: () => {
      stopped = true;
      clearTimeout(timer);
      return last;
    },
  };
}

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
      const wrong = intake.problems.map((problem) => inTheProject(project, problem));
      const subject = subjectThatMayWorkAgain(`what is asked of the project ${project.id}`);
      this.app.troubles.tell(subject, wrong);
    }
    return opened;
  }

  /**
   * Reads now, and again each time so long has passed since the last reading ended: one reading at
   * a time, until it is stopped. `onOpened` is told when a reading opened streams, so that the
   * work on them starts.
   */
  every(everyMs: number, onOpened: () => void): Paced {
    return atAPace(this.app.troubles, THE_READINGS, () => this.read(), { everyMs, onOpened });
  }
}
