import { type Instant, nextRelease, type StreamSnapshot, selectStartable } from "@boros/kernel";
import { dispatchNext, systemCommandMeta } from "./dispatch.ts";
import { handleCommand } from "./handle-command.ts";
import { originOf, stateOf } from "./history.ts";
import type { Application, WorkTransaction } from "./ports.ts";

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
 * Everything it knows is in the store, so it may be stopped at any moment and started again.
 * Streams that wait for a runtime on hold are left waiting: `nextWake` says until when.
 */
export async function runUntilIdle(app: Application): Promise<void> {
  for (;;) {
    const started = startReadyStreams(app);
    const dispatched = await dispatchNext(app);
    if (started === 0 && dispatched === "idle") return;
  }
}

/** When there will be work again: the instant the next runtime on hold takes work. Nothing when none waits. */
export function nextWake(app: Pick<Application, "store" | "clock">): Instant | undefined {
  return app.store.transaction((tx) => nextRelease(snapshotsIn(tx), app.clock.now()));
}
