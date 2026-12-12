import type { Db } from "../db/database";
import type { MergeHistory } from "../pipeline/card-stops";

/** The merges the conflict share is measured over. */
export const FEEDBACK_WINDOW = 20;
/** Fewer merges than this say nothing yet: the limit stays where it is. */
export const FEEDBACK_MIN_MERGES = 5;

/** The shared-file limit moved: what the digest says. */
export interface LimitChange {
  from: number;
  to: number;
  /** Merges with conflict rework, and merges counted. */
  conflicted: number;
  merges: number;
  detail: string;
}

/**
 * The conflict-share feedback (FIX-87). Optimistic concurrency pays for itself only while conflicts stay rare: when
 * the share of the last FEEDBACK_WINDOW merges that needed conflict rework exceeds scheduler.maxConflictShare, the
 * project's shared-file limit drops by one; once the share falls under half of it, the limit goes back.
 */
export class ConflictFeedback {
  constructor(
    private readonly db: Db,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private key(project: string): string {
    return `scheduler.lowered:${project}`;
  }

  /** Whether the project's limit is lowered now. */
  lowered(project: string): boolean {
    return this.db.kvGet(this.key(project)) === "1";
  }

  /** The shared-file limit in force for the project, never under 1. */
  limit(project: string, base: number): number {
    return Math.max(1, base - (this.lowered(project) ? 1 : 0));
  }

  /** Conflicted merges and merges among the project's last FEEDBACK_WINDOW. */
  share(project: string): { conflicted: number; merges: number } {
    const rows = this.db.all<{ conflict: number }>(
      "SELECT conflict FROM merge_outcomes WHERE project = ? ORDER BY seq DESC LIMIT ?",
      project,
      FEEDBACK_WINDOW,
    );
    return { conflicted: rows.filter((r) => r.conflict !== 0).length, merges: rows.length };
  }

  /**
   * Record a merge and re-evaluate the project's limit. Returns the change when the limit moved, null otherwise.
   * `base` is scheduler.sharedFileConcurrency, `maxShare` scheduler.maxConflictShare. Every merge is kept, with what
   * the card needed when known (HEART-163); the feedback reads only the last FEEDBACK_WINDOW.
   */
  recordMerge(
    project: string,
    card: string,
    conflict: boolean,
    base: number,
    maxShare: number,
    history: MergeHistory | null = null,
  ): LimitChange | null {
    this.db.run(
      "INSERT INTO merge_outcomes (project, card_id, conflict, merged_at, conflict_files, runs, rebases) VALUES (?, ?, ?, ?, ?, ?, ?)",
      project,
      card,
      conflict ? 1 : 0,
      this.now().toISOString(),
      JSON.stringify(history?.conflictFiles ?? []),
      history?.runs ?? null,
      history?.rebases ?? null,
    );
    return this.evaluate(project, base, maxShare);
  }

  /** Lower or raise the project's limit from its recorded merges. */
  evaluate(project: string, base: number, maxShare: number): LimitChange | null {
    const { conflicted, merges } = this.share(project);
    if (merges < FEEDBACK_MIN_MERGES) return null;
    const share = conflicted / merges;
    const lowered = this.lowered(project);
    const pct = (x: number) => `${Math.round(x * 100)}%`;
    const measured = `conflict rework in ${conflicted} of the last ${merges} merges (${pct(share)})`;
    if (!lowered && share > maxShare && base > 1) {
      this.db.kvSet(this.key(project), "1");
      return {
        from: base,
        to: base - 1,
        conflicted,
        merges,
        detail: `Shared-file limit lowered from ${base} to ${base - 1}: ${measured}, over scheduler.maxConflictShare (${pct(maxShare)}).`,
      };
    }
    if (lowered && share < maxShare / 2) {
      this.db.kvSet(this.key(project), "0");
      return {
        from: Math.max(1, base - 1),
        to: base,
        conflicted,
        merges,
        detail: `Shared-file limit raised back to ${base}: ${measured}, under half of scheduler.maxConflictShare (${pct(maxShare)}).`,
      };
    }
    return null;
  }
}
