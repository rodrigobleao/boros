import type { Card, Project } from "@boros/shared";
import type { CardsBackend } from "../core/backend";

export interface ReconcilerDeps {
  backend: CardsBackend;
  /** Seconds between two reconciles of one project (`github.reconcileSeconds`). */
  intervalSeconds: () => number;
  /** Replace a project's cached cards with the list GitHub gave (a card gone from GitHub leaves the cache). */
  replace: (project: Project, cards: Card[]) => void;
  /** The heart's problem path. */
  problem: (e: unknown, where: string) => void;
  now: () => Date;
  /**
   * True while boros is offline or GitHub writes still wait in its outbox (FIX-77): GitHub is not asked, and its
   * older state never replaces the cache's newer one.
   */
  paused?: () => boolean;
  /**
   * Called when GitHub confirmed nothing changed (a successful conditional check that read no cards): the project's
   * board is as fresh as a listing, so the heart records it as one (`board.listed`).
   */
  listed?: (project: Project) => void;
}

/**
 * The backend's change check covers issues (ETag), board moves and deleted issues (fingerprint); in case GitHub
 * reports some change through neither, every issue is read again once every this many intervals (hourly at the
 * default interval): it is by far the most expensive read.
 */
const FULL_LISTING_EVERY = 60;

interface ProjectState {
  /** When the last reconcile started (ms), whether it worked or not; null: never in this process. */
  at: number | null;
  /** Repository → ETag of the last listing. */
  etags: Record<string, string>;
  /** GitHub's `x-poll-interval`, in seconds. */
  pollSeconds: number | null;
  /** When every card was last read again, not only what changed (ms). */
  fullAt: number | null;
  /** Counts boros's own writes: a listing that started before one may not hold it. */
  writes: number;
  /** boros changed a card: reconcile at the next read, whatever the interval. */
  due: boolean;
}

/**
 * Keeps the local card cache in step with GitHub: each project at most once per interval (or GitHub's longer
 * `x-poll-interval`), with a conditional request first so an unchanged project costs no listing. The tick reads the
 * cache and never waits on GitHub between two reconciles.
 */
export class Reconciler {
  private readonly states = new Map<string, ProjectState>();
  private readonly running = new Map<string, Promise<void>>();

  constructor(private readonly d: ReconcilerDeps) {}

  private state(slug: string): ProjectState {
    let s = this.states.get(slug);
    if (!s) {
      s = { at: null, etags: {}, pollSeconds: null, fullAt: null, writes: 0, due: false };
      this.states.set(slug, s);
    }
    return s;
  }

  private intervalMs(s: ProjectState): number {
    return Math.max(this.d.intervalSeconds(), s.pollSeconds ?? 0) * 1000;
  }

  /** Whether the project's next read reconciles with GitHub. */
  due(slug: string): boolean {
    const s = this.state(slug);
    return s.due || s.at === null || this.d.now().getTime() - s.at >= this.intervalMs(s);
  }

  /** boros changed one of the project's cards on GitHub: the cache has it, and the next read reconciles. */
  touched(slug: string): void {
    const s = this.state(slug);
    s.writes += 1;
    s.due = true;
  }

  /** Reconcile the project if it is due; a failure keeps the cache and is reported, never thrown. */
  async refresh(project: Project): Promise<void> {
    const running = this.running.get(project.slug);
    if (running) return running;
    if (this.d.paused?.()) return;
    if (!this.due(project.slug)) return;
    const run = this.reconcile(project).finally(() => this.running.delete(project.slug));
    this.running.set(project.slug, run);
    return run;
  }

  private async reconcile(project: Project): Promise<void> {
    const s = this.state(project.slug);
    const now = this.d.now().getTime();
    // A failure waits for the next interval too: GitHub is not asked again on every tick.
    s.at = now;
    s.due = false;
    const writes = s.writes;
    try {
      const full = s.fullAt === null || now - s.fullAt >= FULL_LISTING_EVERY * this.intervalMs(s);
      let etags: Record<string, string> = {};
      if (this.d.backend.changes) {
        const changes = await this.d.backend.changes(project, full ? {} : s.etags);
        s.pollSeconds = changes.pollSeconds;
        etags = changes.etags;
        if (!changes.changed && !full) {
          this.d.listed?.(project);
          return;
        }
      }
      const cards = await this.d.backend.listCards(project);
      if (s.writes !== writes) {
        // boros wrote a card while GitHub was listing: the list may not hold it. The cache does; list again.
        s.due = true;
        return;
      }
      this.d.replace(project, cards);
      s.etags = etags;
      if (full) s.fullAt = now;
    } catch (e) {
      this.d.problem(e, `card reconcile of ${project.slug}`);
    }
  }
}
