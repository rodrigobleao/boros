import type { Card, FeastUpdate, Project } from "@boros/shared";
import { clock } from "../connectivity/connectivity";
import type { Heart } from "../heart";
import { quotaPausedCards } from "../pipeline/runner/parking";
import { reviewsAtGate } from "../pipeline/runner/reviewing";
import type { BatchWait } from "../release/release";
import type { RunSample } from "../scheduler/estimate";
import { anyOverlap, parseScope, type Scope } from "../scheduler/scope";

/**
 * A batched self-update and its drain (FIX-75): what the restart waits for, and what the board and the head show
 * meanwhile. The drain waits only for agent turns under way, never for cards to end (HEART-118).
 */
export class HeartUpdateDrain {
  /**
   * Running cards in review: a restart cannot checkpoint them, so it waits for them. Not those waiting at the turn
   * gate between rounds (FIX-256, ADR 0084), nor those paused for a quota reset, a rescue round's included
   * (boros#1704): nothing of theirs runs, so they are checkpointed and resume after the restart, the paused ones once
   * their stored wake-up is due.
   */
  inReview(this: Heart): string[] {
    const atGate = reviewsAtGate(this.runner);
    const quota = quotaPausedCards(this.runner);
    return this.busyCards().filter((key) => {
      if (atGate.has(key) || quota.has(key)) return false;
      const slash = key.indexOf("/");
      return this.cachedCard(key.slice(0, slash), key.slice(slash + 1))?.status === "review";
    });
  }

  /**
   * Names the running work a restart cannot checkpoint: cards in review, a merge, a rescue, an adoption. A card paused
   * for quota is never one of them (boros#1704).
   */
  restartBlockers(this: Heart): string[] {
    return [
      ...this.inReview(),
      ...(this.merging > 0 ? ["a merge"] : []),
      ...(this.rescue.isActive() ? ["a rescue"] : []),
      ...(this.adopt.isActive() ? ["an adoption"] : []),
    ];
  }

  /**
   * Whether a card may start while an update drains (backfill, FIX-75). Never since HEART-118: a drain no longer
   * waits for cards to end, only for the turns under way, and no new turn starts meanwhile, so a card started then
   * would only be checkpointed before its first turn.
   */
  fitsBefore(this: Heart, _card: Card, _deadline: number, _memo: Map<string, RunSample[]>): boolean {
    return false;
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
    // Past its deadline the time is gone, whether the update holds new cards or gives way to the work it waits for:
    // the board names that work, since when, and whether new cards start meanwhile (boros#1704).
    const overdue = this.updater.overdue();
    if (overdue)
      return {
        state: "draining",
        applyAt: new Date(overdue.deadline).toISOString(),
        merges: 0,
        waitsFor: {
          work: this.drainWaitsFor(),
          since: new Date(overdue.since).toISOString(),
          cardsStart: !this.updater.holding(),
        },
      };
    const drain = this.updater.drain();
    if (drain) return { state: "draining", applyAt: new Date(drain.deadline).toISOString(), merges: 0 };
    const batch = this.updater.batch();
    if (this.updater.holding()) return null;
    if (batch)
      return { state: "batched", applyAt: new Date(batch.applyAt).toISOString(), merges: batch.merges };
    // A heart running releases updates with the next release: a batched patch release is when it applies (FIX-230).
    const releases = this.releases;
    const patch = releases?.patchBatch();
    if (!releases || !patch) return null;
    // Update now releases it early; once its window closed or it was asked for, the board says why it waits (boros#1390).
    const wait = this.releaseWait();
    return {
      state: "batched",
      applyAt: patch.applyAt.toISOString(),
      merges: patch.merges,
      release: {
        batch: releases.batchId() ?? "",
        requested: releases.nowRequested(),
        waiting: wait
          ? { reason: wait.reason, ...(wait.until ? { until: wait.until.toISOString() } : {}) }
          : null,
      },
    };
  }

  /** What a drain past its deadline waits for: the work a restart cannot checkpoint, else the turns under way. */
  drainWaitsFor(this: Heart): string[] {
    const blockers = this.restartBlockers();
    if (blockers.length > 0) return blockers;
    const turns = this.runner.turnsRunning();
    return turns.length > 0 ? turns.map((key) => `${key}'s turn under way`) : ["the next tick to apply it"];
  }

  /**
   * Why the batched patch release waits past its window or after Update now (boros#1390), or null. The tick starts no
   * release under the global kill switch or offline, so those name the hold instead of "going out now".
   */
  releaseWait(this: Heart): BatchWait | null {
    const wait = this.releases?.batchWait() ?? null;
    if (wait?.reason !== "starting") return wait;
    if (this.safety.killReason(null) !== null) return { reason: "kill_switch" };
    if (this.connectivity.isOffline()) return { reason: "offline" };
    return wait;
  }

  /** A pending self-update: its batch window, or its drain; "" when none is due. */
  updateStatus(this: Heart): string {
    // The global kill switch starts no card either (ADR 0068): a batch line must not promise they keep starting.
    const meanwhile =
      this.safety.killReason(null) === null
        ? "cards keep starting meanwhile"
        : "no card starts while the kill switch holds";
    const batch = this.updater.batch();
    if (batch && !this.updater.holding())
      return `update batched: applies at ${clock(new Date(batch.applyAt))} (${batch.merges} merge${batch.merges === 1 ? "" : "s"}); ${meanwhile}.`;
    // Past the drain deadline the line names what the update waits for and since when, whether it holds new cards or
    // gives way to that work (FIX-160, boros#1704).
    const overdue = this.updater.overdue();
    if (overdue) {
      const since = clock(new Date(overdue.since));
      const work = this.drainWaitsFor().join(", ");
      return this.updater.holding()
        ? `Update pending: no new card or interview starts; since ${since} it waits for ${work}.`
        : `Update pending: since ${since} it waits for ${work}, past the drain deadline; new cards and interviews start meanwhile.`;
    }
    if (!this.updater.holding()) {
      const patch = this.releases?.patchBatch();
      if (patch) {
        const merges = `${patch.merges} merge${patch.merges === 1 ? "" : "s"}`;
        // Past its window (or asked for now), a time already gone says nothing: the line says what it waits for.
        const wait = this.releaseWait();
        if (wait) return `patch release batched (${merges}): ${batchWaitText(wait)}; ${meanwhile}.`;
        return `patch release batched: goes out at ${clock(patch.applyAt)} (${merges}); ${meanwhile}.`;
      }
      // A version boros refused stays a state of the update until a newer one runs (HEART-159).
      const blocked = this.updater.blockedUpdate();
      if (!blocked) return "";
      const why = blocked.why ? ` (${blocked.why})` : "";
      const running = blocked.running
        ? ` boros keeps running ${blocked.running}`
        : " boros keeps running its version";
      return `Update blocked: ${blocked.name} was refused${why};${running} until a newer version installs and loads.`;
    }
    const running = this.busyCards().length;
    const drain = this.updater.drain();
    if (running === 0 || !drain)
      return "Update: boros is updating itself; new cards and interviews start after it.";
    const left = Math.max(0, Math.ceil((drain.deadline - this.now().getTime()) / 60_000));
    return `Update pending: no new card or interview starts; draining ${running} running card(s). In ${left} min any still running are checkpointed and continue after the restart.`;
  }
}

/** Why a batched patch release has not gone out yet, in words (boros#1390). */
export function batchWaitText(wait: BatchWait): string {
  const at = wait.until ? ` (next try at ${clock(wait.until)})` : "";
  switch (wait.reason) {
    case "main_ci":
      return `waiting for main's CI to be green${at}`;
    case "retry":
      return `waiting for a retry after a failed step${at}`;
    case "in_progress":
      return "waiting for the release in progress";
    case "kill_switch":
      return "held by the kill switch (`boros revive` releases it)";
    case "offline":
      return "waiting for boros to be back online";
    case "starting":
      return "going out now";
  }
}
