import { selectStartable } from "@boros/kernel";
import { dispatchNext, systemCommandMeta } from "./dispatch.ts";
import { handleCommand } from "./handle-command.ts";
import { originOf, stateOf } from "./history.ts";
import type { Application } from "./ports.ts";

/**
 * Starts the next step of every stream the scheduler picks. Answers how many it started.
 * It reads the history of every stream, which is enough while there are few. A projection of the
 * open streams replaces this reading when the number grows.
 */
export function startReadyStreams(app: Application): number {
  return app.store.transaction((tx) => {
    const histories = new Map(tx.streams().map((id) => [id, tx.eventsOf(id)]));
    const snapshots = [...histories].map(([id, history]) => ({ id, state: stateOf(history) }));
    const startable = selectStartable(snapshots, app.policy);
    for (const id of startable) {
      const origin = originOf(histories.get(id) ?? []);
      if (origin) handleCommand(app, tx, systemCommandMeta(app, origin), id, { type: "StartStep" });
    }
    return startable.length;
  });
}

/**
 * Works until nothing is left to do: no stream to start and no effect to carry out.
 * Everything it knows is in the store, so it may be stopped at any moment and started again.
 */
export async function runUntilIdle(app: Application): Promise<void> {
  for (;;) {
    const started = startReadyStreams(app);
    const dispatched = await dispatchNext(app);
    if (started === 0 && dispatched === "idle") return;
  }
}
