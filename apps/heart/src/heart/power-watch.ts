import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Heart } from "../heart";
import { worktreeFolder } from "../provisioning/worktrees";
import { type PowerReading, PowerWatch, readPower } from "../scheduler/power";
import { perHeart, registerHeartModule } from "./registry";

/** The real power source is read at most this often: `pmset` costs a process per read. */
const READ_EVERY_MS = 30_000;
/** How long one closing of the turn gate lasts; the watch closes it again on every tick while the hold lasts. */
const PARK_MS = 24 * 60 * 60_000;

/** The machine's power source, read at most every READ_EVERY_MS (real time). */
function cachedReader(): () => PowerReading {
  let last: { at: number; reading: PowerReading } | null = null;
  return () => {
    const now = Date.now();
    if (last && now - last.at < READ_EVERY_MS) return last.reading;
    last = { at: now, reading: readPower() };
    return last.reading;
  };
}

/** Per heart: its battery watch and the turn gate it closed (null when it closed none). */
const watches = perHeart((heart: Heart) => {
  const state: { gate: Heart["runner"]["turnGate"] } = { gate: null };
  const read = heart.d.power ?? cachedReader();
  const watch = new PowerWatch({
    read,
    minPercent: () => heart.d.settings.get().scheduler.batteryMinPercent,
    running: () => heart.running.size,
    notify: (title, body) => heart.notify("machine.problem", title, body),
    warn: (line) => heart.d.log?.warn(line),
    park: () => {
      // A gate a self-update closed stays its own; once it opens, the next check closes the watch's.
      if (heart.runner.turnGate !== null) return;
      heart.runner.parkTurns(PARK_MS);
      state.gate = heart.runner.turnGate;
    },
    checkpoint: () => {
      void checkpointRunning(heart);
    },
    release: () => {
      if (state.gate !== null && heart.runner.turnGate === state.gate) heart.runner.parkTurns(null);
      state.gate = null;
      heart.d.log?.warn("power: the battery hold ended; paused cards continue and new cards start again");
      heart.tickSoon();
    },
  });
  return watch;
});

/** How long a checkpoint waits for a card's turn under way to end before it commits the work as it is. */
const TURN_WAIT_MS = 10 * 60_000;

/**
 * Commit every running card's work on its branch, so a battery that dies meanwhile loses none of it. A card whose fang
 * is in a turn is committed once that turn ends (the gate starts no other), never under the agent's own git.
 */
async function checkpointRunning(heart: Heart): Promise<void> {
  const deadline = Date.now() + TURN_WAIT_MS;
  for (const { project, card } of heart.runner.activeCards()) {
    const key = `${project}/${card.id}`;
    while (heart.runner.turnsRunning().includes(key) && Date.now() < deadline)
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    if (heart.batteryHold() === null) return;
    const worktree = join(heart.d.paths.worktrees, project, worktreeFolder(card.id));
    if (!existsSync(worktree)) continue;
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
    watches(this).check();
  }

  /** Why no card starts and running cards are paused for the battery, or null. */
  batteryHold(this: Heart): string | null {
    return watches(this).hold();
  }
}

declare module "./registry" {
  interface HeartMethods extends HeartPowerWatch {}
}

registerHeartModule(HeartPowerWatch);
