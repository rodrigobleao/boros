import {
  type Instant,
  isInFlight,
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

async function snapshotsIn(tx: WorkTransaction): Promise<StreamSnapshot[]> {
  const snapshots: StreamSnapshot[] = [];
  for (const id of await tx.streams()) snapshots.push({ id, state: stateOf(await tx.eventsOf(id)) });
  return snapshots;
}

/**
 * Starts the next step of every stream the scheduler picks. Answers how many it started.
 * It reads the history of every stream, which is enough while there are few. A projection of the
 * open streams replaces this reading when the number grows.
 */
export function startReadyStreams(app: Application): Promise<number> {
  return app.store.transaction(async (tx) => {
    const startable = selectStartable(await snapshotsIn(tx), app.policy, app.clock.now());
    for (const id of startable) {
      const origin = originOf(await tx.eventsOf(id));
      if (origin) await handleCommand(app, tx, systemCommandMeta(app, origin), id, { type: "StartWork" });
    }
    return startable.length;
  });
}

const STRANDED = "The stream waited for an answer that nothing was going to give.";

/**
 * Parks every stream that waits for an answer nobody will give: it is in flight, and no effect of
 * its own is pending. The store records a report and the next effect together, so this cannot
 * happen. It is a net under that rule: a stream left like this would hold one of the places of the
 * policy for ever, and say nothing. Answers how many streams it found.
 */
export function releaseStranded(app: Application): Promise<number> {
  return app.store.transaction(async (tx) => {
    const waitedFor = new Set((await tx.pendingEffects()).map((pending) => pending.stream));
    const snapshots = await snapshotsIn(tx);
    const stranded = snapshots.filter(({ id, state }) => isInFlight(state) && !waitedFor.has(id));
    for (const { id, state } of stranded) {
      const origin = originOf(await tx.eventsOf(id));
      if (!origin || !("ask" in state)) continue;
      const report = { type: "ReportEffectFailure", ask: state.ask, why: STRANDED } as const;
      await handleCommand(app, tx, systemCommandMeta(app, origin), id, report);
    }
    return stranded.length;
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
  await releaseStranded(app);
  const underWay = new Map<StreamId, Promise<void>>();
  for (;;) {
    await startReadyStreams(app);
    const now = app.clock.now();
    for (const pending of await app.store.transaction((tx) => tx.pendingEffects())) {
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
export function nextWake(app: Pick<Application, "store" | "clock">): Promise<Instant | undefined> {
  const now = app.clock.now();
  return app.store.transaction(async (tx) => nextRelease(await snapshotsIn(tx), now));
}
