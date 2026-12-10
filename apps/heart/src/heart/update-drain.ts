import type { Card, FeastUpdate, Project } from "@boros/shared";
import { clock } from "../connectivity/connectivity";
import type { Heart } from "../heart";
import { endsBy, estimateMinutes, type RunSample, runHistory } from "../scheduler/estimate";
import { anyOverlap, parseScope, type Scope } from "../scheduler/scope";

/**
 * A batched self-update and its drain (FIX-75, ADR 0031): what the restart waits for, which cards may still start
 * (backfill), and what the board and the head show meanwhile.
 */
export class HeartUpdateDrain {
  /** Running cards in review: a restart cannot checkpoint them, so it waits for them. */
  inReview(this: Heart): string[] {
    return this.busyCards().filter((key) => {
      const slash = key.indexOf("/");
      return this.cachedCard(key.slice(0, slash), key.slice(slash + 1))?.status === "review";
    });
  }

  /** The project's past card runs, read once per memo (one tick). */
  runSamples(this: Heart, project: string, memo?: Map<string, RunSample[]>): RunSample[] {
    const known = memo?.get(project);
    if (known) return known;
    const history = runHistory(this.d.db, project);
    memo?.set(project, history);
    return history;
  }

  /** Whether a card started now is expected to end by `deadline` (ms): only those start during a drain. */
  fitsBefore(this: Heart, card: Card, deadline: number, memo: Map<string, RunSample[]>): boolean {
    const now = this.now().getTime();
    return endsBy(now, estimateMinutes(card, this.runSamples(card.project, memo)), now, deadline);
  }

  /**
   * Whether a card's write scope overlaps any running card's lease. A backfill never shares files, even where the
   * shared-file limit would allow it: a conflict found at merge time could hold the restart past its deadline.
   */
  overlapsRunning(this: Heart, card: Card): boolean {
    const mine = card.writeScope.map((w) => parseScope(w, card.repo));
    return this.d.db.all<{ scopes: string }>("SELECT scopes FROM leases").some((r) => {
      let held: Scope[];
      try {
        held = JSON.parse(r.scopes) as Scope[];
      } catch {
        // An unreadable lease is taken to overlap: a backfill skipped only costs a slot until the restart.
        return true;
      }
      return anyOverlap(mine, held);
    });
  }

  /** Why a card started while an update drains: it is expected to end before the restart. */
  noteBackfill(this: Heart, project: Project, card: Card, deadline: number): void {
    const reason = `backfill: fits before the update at ${clock(new Date(deadline))}`;
    void this.backend
      .comment(project, card, `### boros started this card during an update drain\n\n${reason}.`)
      .catch((e: unknown) => this.problem(e, `backfill note on ${card.id}`));
  }

  /** The self-update waiting to apply, for the board, or null when none is due. */
  feastUpdate(this: Heart): FeastUpdate | null {
    const drain = this.updater.drain();
    if (drain) return { state: "draining", applyAt: new Date(drain.deadline).toISOString(), merges: 0 };
    const batch = this.updater.batch();
    if (!batch || this.updater.holding()) return null;
    return { state: "batched", applyAt: new Date(batch.applyAt).toISOString(), merges: batch.merges };
  }

  /** A pending self-update: its batch window, or its drain; "" when none is due. */
  updateStatus(this: Heart): string {
    const batch = this.updater.batch();
    if (batch && !this.updater.holding())
      return `update batched: applies at ${clock(new Date(batch.applyAt))} (${batch.merges} merge${batch.merges === 1 ? "" : "s"}); cards keep starting meanwhile.`;
    if (!this.updater.holding()) return "";
    const running = this.busyCards().length;
    const drain = this.updater.drain();
    if (running === 0 || !drain)
      return "Update: boros is updating itself; new cards and interviews start after it.";
    const left = Math.max(0, Math.ceil((drain.deadline - this.now().getTime()) / 60_000));
    return `Update pending: no new card or interview starts; waiting for the agent turns of ${running} running card(s). In ${left} min at most, turns still running are aborted, every card is checkpointed and resumes its session after the restart.`;
  }
}
