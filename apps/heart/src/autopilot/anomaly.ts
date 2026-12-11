import type { Card } from "@boros/shared";

/** How long 'Ready cards, quota available, nothing running' may last in an eating project before boros acts (FIX-189). */
export const IDLE_ANOMALY_MS = 2 * 60_000;

/** What a tick saw of one project. */
export interface IdleSample {
  project: string;
  /**
   * The project consumes its backlog by itself: it eats. Self-consumption (HEART-15) counts too once it exists; until
   * then only an eat does.
   */
  consuming: boolean;
  /** The quota boros plans around has room (no window used up, no eat paused for usage). */
  quotaAvailable: boolean;
  /** Cards of the project running in this process, or waiting to resume after a restart. */
  running: number;
  /** Ready cards whose dependencies and contracts allow a start. */
  ready: readonly Card[];
}

/** What the heart does when the anomaly lasts. */
export interface IdleActions {
  /** Start one of the project's Ready cards the way any start goes; the card started, or null when none could. */
  start: () => Card | null;
  /** Why a Ready card legitimately waits (offline, a self-update, red main, files, quota…), or null when nothing does. */
  why: (card: Card) => string | null;
}

export type IdleOutcome =
  | { project: string; outcome: "started"; card: string }
  | { project: string; outcome: "explained"; why: Array<{ card: string; why: string }> }
  | { project: string; outcome: "bug"; cards: string[] };

/**
 * The 'nothing running' anomaly check (FIX-189). An eating project with Ready cards, quota available and nothing
 * running for IDLE_ANOMALY_MS means the scheduler failed to start what it should: the check starts one card itself, and
 * when none can start and nothing explains why, it reports a bug, so it never waits for the user to notice. It acts at
 * most once per IDLE_ANOMALY_MS while the anomaly lasts; when every Ready card waits for a stated reason, nothing is
 * wrong and nothing is filed.
 */
export class IdleAnomalyCheck {
  private readonly since = new Map<string, number>();

  constructor(private readonly now: () => Date) {}

  /** Whether the project's anomaly holds now (seen on its last sample). */
  holds(project: string): boolean {
    return this.since.has(project);
  }

  observe(sample: IdleSample, actions: IdleActions): IdleOutcome | null {
    const anomalous =
      sample.consuming && sample.quotaAvailable && sample.running === 0 && sample.ready.length > 0;
    if (!anomalous) {
      this.since.delete(sample.project);
      return null;
    }
    const now = this.now().getTime();
    const since = this.since.get(sample.project);
    if (since === undefined) {
      this.since.set(sample.project, now);
      return null;
    }
    if (now - since < IDLE_ANOMALY_MS) return null;
    // Acted on: the clock starts again, so a lasting anomaly is acted on once per window, not on every tick.
    this.since.set(sample.project, now);
    const started = actions.start();
    if (started) return { project: sample.project, outcome: "started", card: started.id };
    const why: Array<{ card: string; why: string }> = [];
    const unexplained: string[] = [];
    for (const card of sample.ready) {
      const reason = actions.why(card);
      if (reason) why.push({ card: card.id, why: reason });
      else unexplained.push(card.id);
    }
    if (unexplained.length === 0) return { project: sample.project, outcome: "explained", why };
    return { project: sample.project, outcome: "bug", cards: unexplained };
  }
}
