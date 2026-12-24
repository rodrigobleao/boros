import { type Application, type ProjectConfig, type Removed, removeEnded, saidBy } from "@boros/application";
import { type Instant, InstantSchema, MS_PER_DAY, type StreamId } from "@boros/kernel";
import { inTheProject } from "./readings.ts";

/**
 * How often a boros that serves begins a pass over what the streams that ended left on the disk.
 * Evidence is kept for days, so a day is no more than how late it goes, and a pass reads the log
 * of every project.
 */
export const REMOVING_EVERY_MS = MS_PER_DAY;

/** A pass that is under way: the projects still to go through, and what it met in each so far. */
type Pass = {
  readonly startedAt: Instant;
  readonly left: ProjectConfig[];
  /** The streams that the pass tried and that kept their leftovers, which it does not try again. */
  readonly tried: Set<StreamId>;
  /** What went wrong in each project so far in this pass. */
  readonly problems: Map<string, string[]>;
};

/**
 * The passes of one boros over its projects, in which the streams that ended long ago lose what
 * their runs and gates left on the disk. A pass is made in the idle moments of the work, when no
 * effect is carried out, and a few streams at a time: each idle moment removes one batch, and asks to
 * be called again at once while some are left, so that the work goes on between batches. One that goes
 * wrong stops nothing: it is told as a trouble, and the next pass tries again.
 */
export class Removals {
  private readonly app: Application;
  private readonly everyMs: number;
  /** The instant from which the next pass is due. Nothing before the first one, which is due at once. */
  private due: Instant | undefined;
  private pass: Pass | undefined;

  constructor(app: Application, everyMs: number = REMOVING_EVERY_MS) {
    this.app = app;
    this.everyMs = everyMs;
  }

  /**
   * The idle moment of a boros that serves: one batch of the pass, which begins unless the last one
   * began less than the pace ago. Answers the instant from which it wants to be called again: now
   * while the pass has more to do, and else when the next pass is due.
   */
  async whenIdle(): Promise<Instant> {
    const now = this.app.clock.now();
    if (this.pass === undefined) {
      if (this.due !== undefined && now < this.due) return this.due;
      const left = [...this.app.projects.all()];
      this.pass = { startedAt: now, left, tried: new Set(), problems: new Map() };
    }
    const pass = this.pass;
    const project = pass.left[0];
    if (project !== undefined && !(await this.batch(pass, project))) pass.left.shift();
    if (pass.left.length > 0) return now;
    this.pass = undefined;
    this.due = InstantSchema.parse(pass.startedAt + this.everyMs);
    return this.due;
  }

  /** Removes one batch in a project, tells what went wrong there in the pass so far, and answers whether some are left. */
  private async batch(pass: Pass, project: ProjectConfig): Promise<boolean> {
    let batch: Removed;
    try {
      batch = await removeEnded(this.app, project, pass.tried);
    } catch (failure) {
      // A log that could not be read is one more thing that kept what the streams of this project
      // left, and the pass has nothing more to go on with in it.
      this.tell(pass, project, [`Nothing that the streams left was removed. ${saidBy(failure)}`]);
      return false;
    }
    for (const stream of batch.kept) pass.tried.add(stream);
    this.tell(pass, project, batch.problems);
    return batch.more;
  }

  /** Tells what went wrong in a project in the pass so far, with these problems added. */
  private tell(pass: Pass, project: ProjectConfig, problems: readonly string[]): void {
    const wrong = [
      ...(pass.problems.get(project.id) ?? []),
      ...problems.map((problem) => inTheProject(project, problem)),
    ];
    pass.problems.set(project.id, wrong);
    this.app.troubles.tell(`what the streams of the project ${project.id} left`, wrong);
  }
}
