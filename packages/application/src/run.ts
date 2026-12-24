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
import { originOf, stoppedOf } from "./history.ts";
import { logOf } from "./log.ts";
import type { Application, Origin, PendingEffect, StoredEvent, WorkTransaction } from "./ports.ts";
import type { Troubles } from "./troubles.ts";

/** The instant before which an effect is not carried out, when it has one. */
function dueAt(pending: PendingEffect): Instant | undefined {
  // unobservable: only the types need the question, since an effect that waits for no instant has none to read.
  return "notBefore" in pending.effect ? pending.effect.notBefore : undefined;
}

/** Whether an effect may be carried out now: no runtime it waits for is on hold, and no pause after a failed try is left. */
function isDue(pending: PendingEffect, now: Instant): boolean {
  const due = dueAt(pending);
  const { retryAt } = pending;
  return (due === undefined || due <= now) && (retryAt === undefined || retryAt <= now);
}

/** The instants still ahead at which an effect that failed is tried again. */
async function retriesIn(tx: WorkTransaction, now: Instant): Promise<Instant[]> {
  const retries = (await tx.pendingEffects()).map((pending) => pending.retryAt);
  return retries.filter((at): at is Instant => at !== undefined && at > now);
}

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
    if (state.status !== "inconsistent") open.push({ id, history, state });
  }
  return open;
}

/** Starts the next step of every stream the scheduler picks. Answers how many it started. */
export function startReadyStreams(app: Application): Promise<number> {
  return app.store.transaction(async (tx) => {
    const startable = selectStartable(await openIn(tx, app.troubles), app.policy, app.clock.now());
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

/**
 * What the work tells an entry point that watches it. A pass is the work looking at the store and
 * acting on what it finds there. Waiting is never part of one, for effects under way or for the
 * next wake: a run or a gate that lasts hours leaves no pass open, and a pass that does not end is
 * work that is stuck.
 */
export type Passes = {
  /** The work starts looking at the store. */
  readonly began: () => void;
  /** The work stops looking, to wait: on the effects under way and on news, or for the next wake. */
  readonly ended: () => void;
  /**
   * Nothing is left to do now: the work ended well and is about to wait for the next wake. Never
   * said after work that failed, which may have left an effect going.
   */
  readonly idle: () => void;
};

/** What `runUntilIdle` tells of the passes: it never says that nothing is left to do, which its caller knows. */
type Looks = Pick<Passes, "began" | "ended">;

/** The passes of a work that nobody watches. */
const UNWATCHED: Looks = { began: () => {}, ended: () => {} };

/** What is asked from outside when nobody says: nothing, ever. A new promise each time, so none gathers waiters. */
const never = () => new Promise<never>(() => {});

/**
 * Works until nothing is left to do now: no stream to start and no effect to carry out.
 * Effects of different streams are carried out at the same time, and the effects of one stream one
 * after the other, in the order they were asked for. How many streams work at once is decided by
 * the scheduler, not here.
 *
 * Everything it knows is in the store, so it may be stopped at any moment and started again.
 * Streams that wait for a runtime on hold, and effects that wait for the next try after a failed
 * one, are left waiting: `nextWake` says until when. Nothing of their stream comes after them to be
 * overtaken: a stream that waits for an effect asks for no other, and the notice of its end is
 * given up once it is taken up again.
 *
 * `asked` answers a promise that settles the next time something is asked from outside: a request,
 * or a word to a stream. Then the store is looked at again at once, so what was asked of one
 * stream does not wait for the work of another to end. Without it, the store is looked at each
 * time an effect ends.
 *
 * `passes` is told when the pass under way, which its caller began, ends to wait on the effects
 * under way, and when another begins as the store is looked at again.
 */
export async function runUntilIdle(
  app: Application,
  asked: () => Promise<unknown> = never,
  passes: Looks = UNWATCHED,
): Promise<void> {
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
    passes.ended();
    try {
      await Promise.race([...underWay.values(), news]);
    } finally {
      // Whatever ended the wait, the work looks at the store again, or its caller does with what failed.
      passes.began();
    }
  }
}

/**
 * When there will be work again: the instant the next runtime on hold takes work, the instant an
 * effect that failed is tried again, or the instant boros takes up again a stream that stopped for
 * a reason outside its work, whichever comes first.
 * A stream waits for its runtime before a run, and a change waits for its reviewer, and both say
 * so in their state. Nothing when nothing waits.
 *
 * `looked` is the instant from which the work last looked for something to do: now, when nobody
 * says. Whoever worked meanwhile hands in the instant before that work, so an instant that came
 * while it worked is answered, and not taken for one that the work already saw.
 */
export function nextWake(
  app: Pick<Application, "store" | "clock" | "policy">,
  looked?: Instant,
): Promise<Instant | undefined> {
  const now = app.clock.now();
  const since = looked ?? now;
  return app.store.transaction(async (tx) => {
    const open = await openIn(tx);
    // A hold that ended after the last pass looked for what to start is a wake now: without it,
    // the work would end with that stream still waiting for a runtime that already takes work.
    const startable = new Set(selectStartable(open, app.policy, now));
    if (open.some(({ id, state }) => startable.has(id) && "hold" in state && state.hold)) return now;
    const released = nextRelease(open, since);
    const revisits = revisitsOf(app, open)
      .map(({ at }) => at)
      .filter((at) => at > since);
    const retries = await retriesIn(tx, since);
    const instants = [...(released === undefined ? [] : [released]), ...retries, ...revisits];
    return instants.length === 0 ? undefined : InstantSchema.parse(Math.min(...instants));
  });
}
