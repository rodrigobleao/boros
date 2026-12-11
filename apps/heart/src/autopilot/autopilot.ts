import type { Card, Project } from "@boros/shared";
import type { Db } from "../db/database";
import { type ClimbOutcome, climb, type LadderDeps, LadderStore } from "./ladder";

export interface AutopilotDeps {
  db: Db;
  now: () => Date;
  /** The ladder's remedies and reads, from the heart. */
  ladder: Omit<LadderDeps, "store" | "now" | "problem">;
  /** Reports a failure that must not stop the tick. */
  problem: (e: unknown, where: string) => void;
}

/**
 * The autopilot (FIX-61, ADR 0069): no blocked card waits for the user to notice it. Each tick hands it the projects'
 * cards for the escalation ladder. Its work runs in the background, one pass at a time, so the tick never waits on
 * it; a pass still running when the next tick comes skips that tick.
 */
export class Autopilot {
  readonly store: LadderStore;
  private ladderRun: Promise<ClimbOutcome[]> | null = null;

  constructor(private readonly d: AutopilotDeps) {
    this.store = new LadderStore(d.db, d.now);
  }

  /** Put every blocked card the ladder owns one rung up, in the background. Resolves with this pass's outcomes. */
  climb(projects: Project[], cardsOf: (project: Project) => Promise<Card[]>): Promise<ClimbOutcome[]> {
    if (this.ladderRun) return this.ladderRun;
    const deps: LadderDeps = {
      ...this.d.ladder,
      store: this.store,
      now: this.d.now,
      problem: this.d.problem,
    };
    const run = (async () => {
      const all: ClimbOutcome[] = [];
      for (const project of projects) {
        const cards = await cardsOf(project).catch((e: unknown) => {
          this.d.problem(e, `reading ${project.slug}'s cards for the autopilot`);
          return null;
        });
        if (cards) all.push(...(await climb(deps, project, cards)));
      }
      return all;
    })()
      .catch((e: unknown) => {
        this.d.problem(e, "the autopilot's ladder");
        return [];
      })
      .finally(() => {
        this.ladderRun = null;
      });
    this.ladderRun = run;
    return run;
  }

  /** Wait for the pass under way (tests). */
  async settled(): Promise<void> {
    await this.ladderRun;
  }
}
