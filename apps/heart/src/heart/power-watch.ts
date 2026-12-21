import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Card } from "@boros/shared";
import { brokenWorktree } from "../git";
import type { Heart } from "../heart";
import { worktreeFolder } from "../provisioning/worktrees";
import { PowerWatch } from "../scheduler/power";
import { perHeart, registerHeartModule } from "./registry";

/** How long one closing of the turn gate lasts; the watch closes it again on every tick while the hold lasts. */
const PARK_MS = 24 * 60 * 60_000;

/** The runner's turn gate as the holders see it (a fake in tests). */
export interface TurnGatePort {
  /** The gate closed now (any identity), or null when it is open. */
  gate: () => object | null;
  /** The runner's parkTurns: close the gate for `maxMs` (a no-op while one is closed), or open it (null). */
  park: (maxMs: number | null) => void;
  /** Real time in ms, the clock the gate's own expiry uses. */
  now: () => number;
}

/**
 * The runner has one turn gate and two holders close it (boros#1555): a self-update's drain and the battery hold. Each
 * says what it wants here, never to the runner directly, so one's opening never opens the other's hold. While the
 * battery holds, the gate is the battery's (closed for PARK_MS); a drain then only records how long it wants it, and
 * gets its own gate back when the battery hold ends. Without the battery the drain drives the gate as it always did.
 */
export class TurnGateHolders {
  private battery = false;
  /** Until when (real time) the drain wants the gate closed, or null. */
  private updateUntil: number | null = null;
  private batteryGate: object | null = null;

  constructor(private readonly g: TurnGatePort) {}

  /** The updater's parkTurns. */
  update(maxMs: number | null): void {
    if (maxMs === null) {
      this.updateUntil = null;
      if (this.battery) this.closeForBattery();
      else this.g.park(null);
      return;
    }
    // Like the runner, a drain's gate keeps the expiry of the closing that made it, until that expiry passes.
    const now = this.g.now();
    const fresh = this.updateUntil === null || this.updateUntil <= now;
    if (this.battery) {
      if (fresh) this.updateUntil = now + Math.max(0, maxMs);
      return;
    }
    if (fresh || this.g.gate() === null) this.updateUntil = now + Math.max(0, maxMs);
    this.g.park(maxMs);
  }

  /** The battery holds: keep the gate closed (on every tick while it lasts). */
  holdForBattery(): void {
    this.battery = true;
    this.closeForBattery();
  }

  /** The battery hold ended: open the gate, or hand it back to a drain still under way. */
  releaseBattery(): void {
    this.battery = false;
    const mine = this.batteryGate !== null && this.g.gate() === this.batteryGate;
    this.batteryGate = null;
    if (!mine) return;
    this.g.park(null);
    const left = this.updateUntil === null ? 0 : this.updateUntil - this.g.now();
    if (left > 0) this.g.park(left);
    else this.updateUntil = null;
  }

  private closeForBattery(): void {
    const gate = this.g.gate();
    if (gate !== null && gate === this.batteryGate) return;
    // A drain's gate expires by itself: the battery's replaces it at once (its waiters see the new gate and wait on).
    if (gate !== null) this.g.park(null);
    this.g.park(PARK_MS);
    this.batteryGate = this.g.gate();
  }
}

/** Per heart: who holds the runner's turn gate. */
const gates = perHeart(
  (heart: Heart) =>
    new TurnGateHolders({
      gate: () => heart.runner.turnGate,
      park: (maxMs) => heart.runner.parkTurns(maxMs),
      now: () => Date.now(),
    }),
);

/**
 * Per heart: its battery watch, or null when the heart has no power port. Only the daemon (main.ts) wires the real
 * one: a heart built in a test never reads the machine's battery.
 */
const watches = perHeart((heart: Heart) => {
  const read = heart.d.power;
  if (!read) return null;
  return new PowerWatch({
    read,
    minPercent: () => heart.d.settings.get().scheduler.batteryMinPercent,
    running: () => checkpointable(heart).length,
    notify: (title, body) => heart.notify("machine.problem", title, body),
    warn: (line) => heart.d.log?.warn(line),
    park: () => gates(heart).holdForBattery(),
    checkpoint: () => {
      checkpoints.set(heart, commitForBattery(heart));
    },
    release: () => {
      gates(heart).releaseBattery();
      heart.d.log?.warn("power: the battery hold ended; paused cards continue and new cards start again");
      heart.tickSoon();
    },
  });
});

/** The battery checkpoint under way (or last run) per heart, so a test can wait for it instead of a fixed delay. */
const checkpoints = new WeakMap<Heart, Promise<void>>();

/**
 * Resolves when the latest battery checkpoint of the heart has ended. Rejects when none ever started, so a test of what
 * a checkpoint leaves alone cannot pass only because the checkpoint was never invoked.
 */
export function batteryCheckpointDone(heart: Heart): Promise<void> {
  return (
    checkpoints.get(heart) ?? Promise.reject(new Error("no battery checkpoint has started on this heart"))
  );
}

/** How long a checkpoint waits for a card's turn under way to end before it commits the work as it is. */
const TURN_WAIT_MS = 10 * 60_000;

/**
 * The cards a checkpoint commits: active cards that are not awaiting approval (they run nothing, as in
 * Heart.checkpointCards; their work is pushed and approved as it is) and whose worktree exists and is not broken (the
 * next run sets a broken one aside with its files). The battery notices count these, not every running card.
 */
function checkpointable(heart: Heart): { project: string; card: Card; worktree: string }[] {
  const out: { project: string; card: Card; worktree: string }[] = [];
  for (const { project, card } of heart.runner.activeCards()) {
    if (heart.runner.awaitingApproval(project, card.id)) continue;
    const worktree = join(heart.d.paths.worktrees, project, worktreeFolder(card.id));
    if (existsSync(worktree) && !brokenWorktree(worktree)) out.push({ project, card, worktree });
  }
  return out;
}

/**
 * Commit every running card's work on its branch, so a battery that dies meanwhile loses none of it. Unlike
 * Heart.checkpointRunning (a restart), it stores no checkpoint and aborts no turn: the cards go on in this process. A
 * card whose fang is in a turn is committed once that turn ends (the gate starts no other), never under the agent's own
 * git.
 */
async function commitForBattery(heart: Heart): Promise<void> {
  const deadline = Date.now() + TURN_WAIT_MS;
  for (const { project, card, worktree } of checkpointable(heart)) {
    const key = `${project}/${card.id}`;
    while (heart.runner.turnsRunning().includes(key) && Date.now() < deadline)
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    if (heart.batteryHold() === null) return;
    // The list was built before the waits: a worktree can be gone or broken by now.
    if (!existsSync(worktree) || brokenWorktree(worktree)) continue;
    await heart.runner
      .keepWork(worktree, `wip(${card.id}): checkpoint on low battery`)
      .catch((e: unknown) => heart.problem(e, `battery checkpoint of ${project}/${card.id}`));
  }
}

/**
 * The battery hold (boros#1555): the tick checks the power source once per round; under scheduler.batteryMinPercent no
 * new card starts and running cards are checkpointed and paused at the turn gate, until AC power returns or the charge
 * rises above it. The eat state is never touched.
 */
export class HeartPowerWatch {
  /** Read the power source and apply the battery hold (once per tick). */
  watchPower(this: Heart): void {
    watches(this)?.check();
  }

  /**
   * The self-update's parkTurns (wired in heart.ts): the drain closes or opens the turn gate through its holders, so it
   * never opens a gate the battery holds, nor the battery a drain's.
   */
  parkTurnsForUpdate(this: Heart, maxMs: number | null): void {
    gates(this).update(maxMs);
  }

  /** Why no card starts and running cards are paused for the battery, or null. */
  batteryHold(this: Heart): string | null {
    return watches(this)?.hold() ?? null;
  }
}

declare module "./registry" {
  interface HeartMethods extends HeartPowerWatch {}
}

registerHeartModule(HeartPowerWatch);
