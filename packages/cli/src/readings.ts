import { type Application, takeIn } from "@boros/application";
import { MS_PER_MINUTE } from "@boros/kernel";

/**
 * How often the places where work is asked are read while boros serves. Whoever asks waits a
 * minute at most, and GitHub is asked sixty times an hour, of the five thousand that it allows.
 */
export const READING_EVERY_MS = MS_PER_MINUTE;

type Say = (line: string) => void;

function toErrorOutput(line: string): void {
  process.stderr.write(`boros: ${line}\n`);
}

/** What a failure said, whatever was thrown. */
function saidBy(failure: unknown): string {
  return failure instanceof Error ? failure.message : String(failure);
}

/**
 * The readings of the places where work is asked of the projects of one boros. A reading takes in
 * what waits there. One that fails stops nothing and parks nothing: what went wrong is said on the
 * error output, once for as long as it stays wrong, and the next reading tries again.
 */
export class Readings {
  private readonly app: Application;
  private readonly say: Say;
  /** What the last reading found wrong. It was said, and is not said again while it lasts. */
  private said: ReadonlySet<string> = new Set();

  constructor(app: Application, say: Say = toErrorOutput) {
    this.app = app;
    this.say = say;
  }

  /** Reads what is asked of every project, once. Answers how many streams that opened. */
  async read(): Promise<number> {
    let opened = 0;
    const problems = new Set<string>();
    for (const project of this.app.projects.all()) {
      const intake = await takeIn(this.app, project);
      opened += intake.opened.length;
      for (const problem of intake.problems) problems.add(`${project.id}: ${problem}`);
    }
    for (const problem of problems) if (!this.said.has(problem)) this.say(problem);
    this.said = problems;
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
      const opened = await this.read().catch((failure: unknown) => {
        if (!stopped) this.say(saidBy(failure));
        return 0;
      });
      if (stopped) return;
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
