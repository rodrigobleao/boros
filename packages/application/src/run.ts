import {
  heldBack,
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
import { heldSinceOf, originOf, stoppedOf } from "./history.ts";
import { logOf } from "./log.ts";
import type { Application, Origin, PendingEffect, StoredEvent, WorkTransaction } from "./ports.ts";
import type { Troubles } from "./troubles.ts";

/** A stream that is open, as a pass reads it: its events, and the state that they give. */
type OpenStream = StreamSnapshot & { readonly history: readonly StoredEvent[] };

/**
 * The streams that a pass looks at: the open ones, each with its events. A stream that ended is
 * not read, so a pass costs the same however many ended before. `isOpen`, in the kernel, says
 * which streams these are and why no pass finds anything to do in the others.
 *
 * A stream whose log makes no sense is none of them: one whose events cannot be read is told as a
 * trouble, and nothing is done for it. Every other stream goes on.
 */
async function openIn(tx: WorkTransaction, troubles?: Troubles): Promise<OpenStream[]> {
  const open: OpenStream[] = [];
  for (const id of await tx.openStreams()) {
    const { history, state } = await logOf(tx, id, troubles);
    if (state.status !== "inconsistent") open.push({ id, history, state, heldSince: heldSinceOf(history) });
  }
  return open;
}

/** Starts the streams of a snapshot that the scheduler picks. Answers how many it started. */
async function startIn(app: Application, tx: WorkTransaction, open: readonly OpenStream[], now: Instant) {
  const startable = selectStartable(open, app.policy, now);
  for (const id of startable) {
    const origin = originOf(await tx.eventsOf(id));
    // unobservable: only the types need the question, since a stream that may start has a first event to read its origin from.
    if (origin) await handleCommand(app, tx, systemCommandMeta(app, origin), id, { type: "StartWork" });
  }
  return startable.length;
}

/** Starts the next step of every stream the scheduler picks. Answers how many it started. */
export function startReadyStreams(app: Application): Promise<number> {
  return app.store.transaction(async (tx) =>
    startIn(app, tx, await openIn(tx, app.troubles), app.clock.now()),
  );
}

/**
 * Starts what the scheduler picks, and answers the effects that may be carried out now: all those
 * that are pending, except the ones of streams that wait for a runtime on hold, which the kernel
 * holds back until that hold ends and until no other stream asks that runtime first. Both come from
 * one reading of the store, so an effect is never judged by a hold that has changed since.
 */
function startAndCollect(app: Application): Promise<PendingEffect[]> {
  return app.store.transaction(async (tx) => {
    const now = app.clock.now();
    const open = await openIn(tx, app.troubles);
    await startIn(app, tx, open, now);
    const waiting = heldBack(open, app.policy, now);
    return (await tx.pendingEffects()).filter((pending) => !waiting.has(pending.stream));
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
    const open = await openIn(tx, app.troubles);
    const stranded = open.filter(({ id, state }) => isInFlight(state) && !waitedFor.has(id));
    for (const { id, state, history } of stranded) {
      const origin = originOf(history);
      if (!origin || !("ask" in state)) continue;
      const report = { type: "ReportEffectFailure", ask: state.ask, why: STRANDED } as const;
      await handleCommand(app, tx, systemCommandMeta(app, origin), id, report);
    }
    return stranded.length;
  });
}

/** The instant from which each stopped stream is taken up again by boros itself, for the ones that are. */
function revisitsOf(app: Pick<Application, "policy">, open: readonly OpenStream[]) {
  const due: { id: StreamId; origin: Origin; at: Instant }[] = [];
  for (const { id, history } of open) {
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
    for (const { id, origin, at } of revisitsOf(app, await openIn(tx, app.troubles))) {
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
    for (const pending of await startAndCollect(app)) {
      if (underWay.has(pending.stream)) continue;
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
    const open = await openIn(tx);
    const released = nextRelease(open, app.policy, now);
    const revisits = revisitsOf(app, open)
      .map(({ at }) => at)
      .filter((at) => at > now);
    const instants = [...(released === undefined ? [] : [released]), ...revisits];
    return instants.length === 0 ? undefined : InstantSchema.parse(Math.min(...instants));
  });
}
