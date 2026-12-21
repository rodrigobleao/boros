import {
  type Instant,
  nextRelease,
  type StreamId,
  type StreamSnapshot,
  selectStartable,
} from "@boros/kernel";
import { dispatch, systemCommandMeta } from "./dispatch.ts";
import { handleCommand } from "./handle-command.ts";
import { originOf, stateOf } from "./history.ts";
import type { Application, PendingEffect, WorkTransaction } from "./ports.ts";

/** The instant before which an effect is not carried out, when it has one. */
function dueAt(pending: PendingEffect): Instant | undefined {
  return pending.effect.kind === "ReviewChange" ? pending.effect.notBefore : undefined;
}

function isDue(pending: PendingEffect, now: Instant): boolean {
  const due = dueAt(pending);
  return due === undefined || due <= now;
}

function snapshotsIn(tx: WorkTransaction): StreamSnapshot[] {
  return tx.streams().map((id) => ({ id, state: stateOf(tx.eventsOf(id)) }));
}

/**
 * Starts the next step of every stream the scheduler picks. Answers how many it started.
 * It reads the history of every stream, which is enough while there are few. A projection of the
 * open streams replaces this reading when the number grows.
 */
export function startReadyStreams(app: Application): number {
  return app.store.transaction((tx) => {
    const startable = selectStartable(snapshotsIn(tx), app.policy, app.clock.now());
    for (const id of startable) {
      const origin = originOf(tx.eventsOf(id));
      if (origin) handleCommand(app, tx, systemCommandMeta(app, origin), id, { type: "StartStep" });
    }
    return startable.length;
  });
}

/**
 * Works until nothing is left to do now: no stream to start and no effect to carry out.
 * Effects of different streams are carried out at the same time, and the effects of one stream one
 * after the other, in the order they were asked for. How many streams work at once is decided by
 * the scheduler, not here.
 *
 * Everything it knows is in the store, so it may be stopped at any moment and started again.
 * Streams that wait for a runtime on hold are left waiting: `nextWake` says until when.
 */
export async function runUntilIdle(app: Application): Promise<void> {
  const underWay = new Map<StreamId, Promise<void>>();
  for (;;) {
    startReadyStreams(app);
    const now = app.clock.now();
    for (const pending of app.store.transaction((tx) => tx.pendingEffects())) {
      if (underWay.has(pending.stream) || !isDue(pending, now)) continue;
      const carried = dispatch(app, pending).finally(() => underWay.delete(pending.stream));
      underWay.set(pending.stream, carried);
    }
    if (underWay.size === 0) return;
    await Promise.race(underWay.values());
  }
}

/**
 * When there will be work again: the instant the next runtime on hold takes work. A stream waits
 * for its runtime before a run, and a change waits for its reviewer, and both say so in their
 * state. Nothing when nothing waits.
 */
export function nextWake(app: Pick<Application, "store" | "clock">): Instant | undefined {
  const now = app.clock.now();
  return app.store.transaction((tx) => nextRelease(snapshotsIn(tx), now));
}
