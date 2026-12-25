import {
  holdsInForce,
  type Instant,
  InstantSchema,
  isInFlight,
  isMachineWatched,
  nextRelease,
  type PlacesOpen,
  placesHeld,
  placesOpenFor,
  revisitAt,
  type StreamId,
  type StreamSnapshot,
  selectStartable,
  waitingForPlace,
  wantsPlace,
} from "@boros/kernel";
import { DISK_LOOK_AGAIN_MS, lookAtDisk, waitsForDisk } from "./disk.ts";
import { dispatch, systemCommandMeta } from "./dispatch.ts";
import { handleCommand } from "./handle-command.ts";
import { originOf, stoppedOf } from "./history.ts";
import { logOf } from "./log.ts";
import {
  holdsBackNewPlaces,
  type LimitsOnNextWake,
  readMachine,
  type SeenByPass,
  seenWithNothingHeldBack,
} from "./machine.ts";
import type { Application, Origin, PendingEffect, StoredEvent, WorkTransaction } from "./ports.ts";
import type { Troubles } from "./troubles.ts";

export type StreamIds = ReadonlySet<StreamId>;

const NO_STREAMS: StreamIds = new Set();

export type SeenByLastPass = SeenByPass & { readonly holding: StreamIds };

type PlacesOfPass = { readonly places: PlacesOpen; readonly keeping: StreamIds };

/** The instant before which an effect is not carried out, when it has one. */
function dueAt(pending: PendingEffect): Instant | undefined {
  // unobservable: types: only the types need the question, since an effect that waits for no instant has none to read.
  return "notBefore" in pending.effect ? pending.effect.notBefore : undefined;
}

/** Whether an effect may be carried out now: no runtime it waits for is on hold, and no pause after a failed try is left. */
function isDue(pending: PendingEffect, now: Instant): boolean {
  const due = dueAt(pending);
  const { retryAt } = pending;
  return (due === undefined || due <= now) && (retryAt === undefined || retryAt <= now);
}

/** The instants still ahead at which an effect that failed is tried again. */
function retriesIn(pending: readonly PendingEffect[], now: Instant): Instant[] {
  const retries = pending.map((each) => each.retryAt);
  return retries.filter((at): at is Instant => at !== undefined && at > now);
}

/** A stream that is open, as a pass reads it: its events, and the state that they give. */
type OpenStream = StreamSnapshot & { readonly history: readonly StoredEvent[]; readonly origin: Origin };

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
    const origin = originOf(history);
    if (origin && state.status !== "inconsistent") open.push({ id, history, state, origin });
  }
  return open;
}

/**
 * Starts the next step of every stream the scheduler picks. Each one is told the holds that the
 * scheduler saw, so that it starts on the route that the scheduler found free: its own, or the one
 * that its role names to use while its own is held. Answers how many it started.
 */
export function startReadyStreams(
  app: Application,
  placesOpen: number = app.policy.maxConcurrentStreams,
): Promise<number> {
  return app.store.transaction(async (tx) => {
    const open = await openIn(tx, app.troubles);
    const at = app.clock.now();
    const startable = selectStartable(open, app.policy, placesOpen, at);
    const start = { type: "StartWork", held: holdsInForce(open, at) } as const;
    for (const { id, origin } of open) {
      if (startable.includes(id)) await handleCommand(app, tx, systemCommandMeta(app, origin), id, start);
    }
    return startable.length;
  });
}

const STRANDED = "The stream waited for an answer that nothing was going to give.";

/**
 * Parks every stream that waits for an answer nobody will give: it is in flight, and no effect of
 * its own is pending. The store records a report and the next effect together, so this cannot
 * happen. It is a net under that rule: a stream left like this would wait for ever, most often in
 * one of the places of the policy, and say nothing. Answers how many streams it found.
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

async function streamsLeftHoldingPlace(app: Application): Promise<StreamIds> {
  if (!isMachineWatched(app.policy)) return NO_STREAMS;
  const workingOutside = (await app.underWay.list()).map((work) => work.ref.stream);
  const pending = await app.store.transaction((tx) => tx.pendingEffects());
  const triedBefore = pending.filter(({ retryAt }) => retryAt !== undefined).map(({ stream }) => stream);
  return new Set([...workingOutside, ...triedBefore]);
}

function streamsStillHoldingPlace(app: Application, heldBefore: StreamIds): Promise<StreamIds> {
  const now = app.clock.now();
  return app.store.transaction(async (tx) => {
    const open = await openIn(tx);
    const holding = open.filter(({ id, state }) => heldBefore.has(id) && wantsPlace(state, now));
    return new Set(holding.map(({ id }) => id));
  });
}

async function openPlacesForPass(app: Application, heldBefore: StreamIds): Promise<PlacesOfPass> {
  const reading = await readMachine(app);
  const keeping = holdsBackNewPlaces(reading) ? await streamsStillHoldingPlace(app, heldBefore) : NO_STREAMS;
  return { places: placesOpenFor(reading, app.policy, keeping.size), keeping };
}

export async function readPlacesOpenNow(app: Application): Promise<PlacesOpen> {
  const { places } = await openPlacesForPass(app, await streamsLeftHoldingPlace(app));
  return places;
}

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
 * The disk of the data folder is looked at, and told as a trouble, each time the store is. While it
 * is under the floor of the policy, no stream starts and no effect that starts a run or a round of
 * gates is carried out: they wait as for a runtime on hold, and spend no attempt. What only touches
 * the repository is carried out, and what is already under way is left to end. It answers what its
 * last pass saw of the disk, for `nextWake`: what that pass held back for the disk is in no state of
 * the store, so only that reading knows of it.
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
  heldBefore?: StreamIds,
): Promise<SeenByLastPass> {
  await releaseStranded(app);
  await revisitStopped(app);
  let holding = heldBefore ?? (await streamsLeftHoldingPlace(app));
  const underWay = new Map<StreamId, Promise<void>>();
  for (;;) {
    // Taken before the store is read: what is asked while it is read is then not missed.
    const news = asked();
    const disk = await lookAtDisk(app);
    const { places, keeping } = await openPlacesForPass(app, holding);
    if (disk.kind !== "short") await startReadyStreams(app, places.open);
    const next = await effectsToCarryOutNow(app, { disk, places, keeping }, underWay);
    holding = next.holding;
    for (const pending of next.effects) {
      const carried = dispatch(app, pending).finally(() => underWay.delete(pending.stream));
      underWay.set(pending.stream, carried);
    }
    if (underWay.size === 0) return { disk, places, holding };
    passes.ended();
    try {
      await Promise.race([...underWay.values(), news]);
    } finally {
      // Whatever ended the wait, the work looks at the store again, or its caller does with what failed.
      passes.began();
    }
  }
}

function putStreamsKeepingPlaceFirst(open: readonly OpenStream[], keeping: StreamIds): OpenStream[] {
  const keepsPlace = ({ id }: OpenStream) => keeping.has(id);
  return [...open.filter(keepsPlace), ...open.filter((each) => !keepsPlace(each))];
}

function effectsToCarryOutNow(
  app: Application,
  { disk, places, keeping }: SeenByPass & PlacesOfPass,
  underWay: ReadonlyMap<StreamId, unknown>,
) {
  const now = app.clock.now();
  return app.store.transaction(async (tx) => {
    const pending = await tx.pendingEffects();
    const open = putStreamsKeepingPlaceFirst(await openIn(tx), keeping);
    const atWork = new Set(underWay.keys());
    const waiting = new Set(waitingForPlace(open, places.open, now, atWork));
    const effects = pending.filter(
      (each) =>
        !underWay.has(each.stream) &&
        !waiting.has(each.stream) &&
        isDue(each, now) &&
        !waitsForDisk(disk, each),
    );
    return { effects, holding: new Set(placesHeld(open, places.open, now, atWork)) };
  });
}

/**
 * When there will be work again: the instant the next runtime on hold takes work, the instant an
 * effect that failed is tried again, the instant boros takes up again a stream that stopped for a
 * reason outside its work, or, while the disk of the data folder is short, the next look at it,
 * whichever comes first.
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
  { disk, places }: LimitsOnNextWake = seenWithNothingHeldBack(app.policy),
): Promise<Instant | undefined> {
  const now = app.clock.now();
  const since = looked ?? now;
  // why: the store does not say what the last pass held back, so a disk read anew here, with room since that pass, would leave the work with no wake; held by "wakes the work for what a pass held back, also when room comes back before the wake is asked"
  const short = disk.kind === "short";
  return app.store.transaction(async (tx) => {
    const open = await openIn(tx);
    const pending = await tx.pendingEffects();
    // A hold that ended after the last pass looked for what to start is a wake now: without it,
    // the work would end with that stream still waiting for a runtime that already takes work.
    const startable = new Set(selectStartable(open, app.policy, places.open, now));
    const held = open.some(({ id, state }) => startable.has(id) && "hold" in state && state.hold);
    if (held && !short) return now;
    // What the short disk held back starts at the next look at it: never now, or the work would spin.
    const heldBack =
      startable.size > 0 || pending.some((each) => isDue(each, now) && waitsForDisk(disk, each));
    // why: a full disk that nothing waits for wakes nobody; held by "keeps nobody awake when nothing waits for it, so the work ends as it would with room"
    const looks = short && heldBack ? [InstantSchema.parse(now + DISK_LOOK_AGAIN_MS)] : [];
    const released = nextRelease(open, since);
    const revisits = revisitsOf(app, open)
      .map(({ at }) => at)
      .filter((at) => at > since);
    const retries = retriesIn(pending, since);
    const instants = [...(released === undefined ? [] : [released]), ...retries, ...revisits, ...looks];
    return instants.length === 0 ? undefined : InstantSchema.parse(Math.min(...instants));
  });
}
