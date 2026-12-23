import {
  type Instant,
  InstantSchema,
  isInFlight,
  nextRelease,
  revisitAt,
  type StreamId,
  type StreamSnapshot,
  selectStartable,
} from "@boros/kernel";
import { dispatch, systemCommandMeta } from "./dispatch.ts";
import { handleCommand } from "./handle-command.ts";
import { originOf, stateOf, stoppedOf } from "./history.ts";
import type { Application, Origin, PendingEffect, WorkTransaction } from "./ports.ts";

/** The instant before which an effect is not carried out, when it has one. */
function dueAt(pending: PendingEffect): Instant | undefined {
  // unobservable: only the types need the question, since an effect that waits for no instant has none to read.
  return "notBefore" in pending.effect ? pending.effect.notBefore : undefined;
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

/** The instant from which each stopped stream is taken up again by boros itself, for the ones that are. */
async function revisitsIn(app: Pick<Application, "policy">, tx: WorkTransaction) {
  const due: { id: StreamId; origin: Origin; at: Instant }[] = [];
  for (const id of await tx.streams()) {
    const history = await tx.eventsOf(id);
    const stopped = stoppedOf(history);
    const origin = originOf(history);
    const at = stopped && revisitAt(stopped, app.policy);
    if (origin && at !== undefined) due.push({ id, origin, at });
  }
  return due;
}

/**
 * Takes up again every stream that stopped for a reason that is not in its work, once the wait of
 * the policy is over: a network, a registry or a service that failed is usually back. Nobody is
 * asked. A stream that the rules do not let go on, as one with nothing left to spend, stays as it
 * is.
 */
export function revisitStopped(app: Application): Promise<void> {
  return app.store.transaction(async (tx) => {
    const now = app.clock.now();
    for (const { id, origin, at } of await revisitsIn(app, tx)) {
      if (at > now) continue;
      await handleCommand(app, tx, systemCommandMeta(app, origin), id, { type: "ResumeStream" });
    }
  });
}

/** What is asked from outside when nobody says: nothing, ever. A new promise each time, so none gathers waiters. */
const never = () => new Promise<never>(() => {});

/**
 * Works until nothing is left to do now: no stream to start and no effect to carry out.
 * Effects of different streams are carried out at the same time, and the effects of one stream one
 * after the other, in the order they were asked for. How many streams work at once is decided by
 * the scheduler, not here.
 *
 * Everything it knows is in the store, so it may be stopped at any moment and started again.
 * Streams that wait for a runtime on hold are left waiting: `nextWake` says until when.
 *
 * `asked` answers a promise that settles the next time something is asked from outside: a request,
 * or a word to a stream. Then the store is looked at again at once, so what was asked of one
 * stream does not wait for the work of another to end. Without it, the store is looked at each
 * time an effect ends.
 */
export async function runUntilIdle(app: Application, asked: () => Promise<unknown> = never): Promise<void> {
  await releaseStranded(app);
  await revisitStopped(app);
  const underWay = new Map<StreamId, Promise<void>>();
  for (;;) {
    // Taken before the store is read: what is asked while it is read is then not missed.
    const news = asked();
    await startReadyStreams(app);
    const now = app.clock.now();
    for (const pending of await app.store.transaction((tx) => tx.pendingEffects())) {
      if (underWay.has(pending.stream) || !isDue(pending, now)) continue;
      const carried = dispatch(app, pending).finally(() => underWay.delete(pending.stream));
      underWay.set(pending.stream, carried);
    }
    if (underWay.size === 0) return;
    await Promise.race([...underWay.values(), news]);
  }
}

/**
 * When there will be work again: the instant the next runtime on hold takes work, or the instant
 * boros takes up again a stream that stopped for a reason outside its work, whichever comes first.
 * A stream waits for its runtime before a run, and a change waits for its reviewer, and both say
 * so in their state. Nothing when nothing waits.
 */
export function nextWake(app: Pick<Application, "store" | "clock" | "policy">): Promise<Instant | undefined> {
  const now = app.clock.now();
  return app.store.transaction(async (tx) => {
    const released = nextRelease(await snapshotsIn(tx), now);
    const revisits = (await revisitsIn(app, tx)).map(({ at }) => at).filter((at) => at > now);
    const instants = [...(released === undefined ? [] : [released]), ...revisits];
    return instants.length === 0 ? undefined : InstantSchema.parse(Math.min(...instants));
  });
}
