import {
  holdsInForce,
  type Instant,
  InstantSchema,
  isInFlight,
  nextRelease,
  revisitAt,
  type StreamId,
  type StreamSnapshot,
  selectStartable,
  waitingForPlace,
} from "@boros/kernel";
import { passOverWaitGivenUp } from "../agent/closing.ts";
import { tellRedTrunks } from "../gates/red-trunk.ts";
import {
  DISK_LOOK_AGAIN_MS,
  type DiskReading,
  lookAtDisk,
  ROOM,
  waitsForDisk,
} from "../installation/disk.ts";
import { tellWhatEffectLeftRunning } from "../installation/processes-left.ts";
import { handleCommand, systemCommandMeta } from "../log/handle-command.ts";
import { originOf, stoppedOf } from "../log/history.ts";
import { logOf } from "../log/log.ts";
import type { Troubles } from "../log/troubles.ts";
import { streamsBehindFirstInLine, waitsForTurnInLine } from "../merge/entry-line.ts";
import type { Application, Origin, PendingEffect, StoredEvent, WorkTransaction } from "../ports.ts";
import { RehearsalsBesideWork, readRehearsalsAhead } from "../queue/rehearse-stopped-queue.ts";
import {
  findWhatStoppedQueuesHold,
  type IsQueueStopped,
  isRevisitHeldByStoppedQueue,
  readStoppedQueues,
  type StreamsUnderWay,
} from "../queue/stopped-queue.ts";
import { NoticesOfStopsBesideWork, readNoticesOfStopsAhead } from "../queue/tell-stopped-queues.ts";
import { addNamedStreamsToSnapshots, parkOrResumeStreamsNamingOthers } from "../requests/after.ts";
import { dispatch } from "./dispatch.ts";
import { type EndOfPass, nameEndOfPass } from "./end-of-pass.ts";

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

async function openIn(tx: WorkTransaction, troubles?: Troubles): Promise<OpenStream[]> {
  const open: OpenStream[] = [];
  for (const id of await tx.openStreams()) {
    const { history, state } = await logOf(tx, id, troubles);
    const origin = originOf(history);
    if (origin && state.status !== "inconsistent") open.push({ id, history, state, origin });
  }
  return open;
}

const NOTHING_UNDER_WAY: StreamsUnderWay = new Set();

async function readWhatMayGoOn(tx: WorkTransaction, open: readonly OpenStream[], underWay: StreamsUnderWay) {
  const pending = await tx.pendingEffects();
  const isQueueStopped = await readStoppedQueues(tx, [...open, ...pending]);
  const held = findWhatStoppedQueuesHold(isQueueStopped, open, pending, underWay);
  const behind = await streamsBehindFirstInLine(tx, open, pending);
  return {
    isQueueStopped,
    behind,
    takingNoPlace: new Set([...behind, ...held.streamsTakingNoPlace]),
    effects: pending.filter((each) => !held.effects.has(each)),
  };
}

/**
 * Starts the next step of every stream the scheduler picks. Each one is told the holds that the
 * scheduler saw, so that it starts on the route that the scheduler found free: its own, or the one
 * that its role names to use while its own is held. Answers how many it started.
 */
export function startReadyStreams(
  app: Application,
  seen: DiskReading = ROOM,
  underWay: StreamsUnderWay = NOTHING_UNDER_WAY,
): Promise<number> {
  return app.store.transaction(async (tx) => {
    if (app.closing?.hasBegun()) return 0;
    const open = await parkOrResumeStreamsNamingOthers(app, tx, await openIn(tx, app.troubles));
    if (seen.kind === "short") return 0;
    const at = app.clock.now();
    const { takingNoPlace } = await readWhatMayGoOn(tx, open, underWay);
    const startable = selectStartable(open, app.policy, at, takingNoPlace);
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
function revisitsOf(
  app: Pick<Application, "policy">,
  open: readonly OpenStream[],
  isQueueStopped: IsQueueStopped,
) {
  const due: { id: StreamId; origin: Origin; at: Instant }[] = [];
  for (const stream of open) {
    const { id, history } = stream;
    const stopped = stoppedOf(history);
    if (stopped && isRevisitHeldByStoppedQueue(isQueueStopped, stream, stopped)) continue;
    const origin = originOf(history);
    const at = stopped && revisitAt(stopped, app.policy);
    if (origin && at !== undefined) due.push({ id, origin, at });
  }
  return due;
}

export function revisitStopped(app: Application): Promise<void> {
  return app.store.transaction(async (tx) => {
    if (app.closing?.hasBegun()) return;
    const now = app.clock.now();
    const open = await openIn(tx, app.troubles);
    for (const { id, origin, at } of revisitsOf(app, open, await readStoppedQueues(tx, open))) {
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
  readonly ended: (end: EndOfPass) => void;
  readonly idle: () => void;
};

/** What `runUntilIdle` tells of the passes: it never says that nothing is left to do, which its caller knows. */
type Looks = Pick<Passes, "began" | "ended">;

/** The passes of a work that nobody watches. */
const UNWATCHED: Looks = { began: () => {}, ended: () => {} };

export type WakeTimer = { readonly ended: Promise<unknown>; readonly clear: () => void };
export type WakeTimers = { readonly startWakeTimer?: (ms: number) => WakeTimer };

/** What is asked from outside when nobody says: nothing, ever. A new promise each time, so none gathers waiters. */
const never = () => new Promise<never>(() => {});

function carryOutUnlessClosing(app: Application, pending: PendingEffect): Promise<void> {
  return dispatch(app, pending)
    .then(() => tellWhatEffectLeftRunning(app, pending))
    .catch(passOverWaitGivenUp);
}

/**
 * Works until nothing is left to do now: no stream to start and no effect to carry out.
 *
 * Everything it knows is in the store, so it may be stopped at any moment and started again.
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
  startWakeTimer?: WakeTimers["startWakeTimer"],
): Promise<DiskReading> {
  await releaseStranded(app);
  const underWay = new Map<StreamId, Promise<void>>();
  const rehearsals = new RehearsalsBesideWork(app);
  const notices = new NoticesOfStopsBesideWork(app);
  const listAllUnderWay = () => [
    ...underWay.values(),
    ...rehearsals.listUnderWay(),
    ...notices.listUnderWay(),
  ];
  while (!app.closing?.hasBegun()) {
    // Taken before the store is read: what is asked while it is read is then not missed.
    const news = asked();
    // why: work that ends while the store is read leaves its stream with more to do; held by "is followed by what it left to do, though that reading saw nothing left"
    const wasWorkUnderWay = listAllUnderWay().length > 0;
    const lookedSince = app.clock.now();
    await revisitStopped(app);
    const disk = await lookAtDisk(app);
    await startReadyStreams(app, disk, underWay);
    // why: an effect that ends while the next wake is read would leave the work waiting on nothing; held by "is set by a wake read before the effects are carried out, so work that ends at once is not missed"
    const wake = startWakeTimer && (await nextWake(app, lookedSince, disk, underWay));
    const rehearsalDue = await rehearsals.findRehearsalDue(disk);
    const noticesDue = await notices.tellTroublesAndFindNoticesDue();
    await tellRedTrunks(app);
    for (const pending of await effectsToCarryOutNow(app, disk, underWay)) {
      const carried = carryOutUnlessClosing(app, pending).finally(() => underWay.delete(pending.stream));
      underWay.set(pending.stream, carried);
      app.closing?.keepWorkUntilItEnds(carried);
    }
    rehearsals.startRehearsalOf(rehearsalDue);
    notices.startNotices(noticesDue);
    const allUnderWay = listAllUnderWay();
    if (allUnderWay.length === 0 && !wasWorkUnderWay) return disk;
    if (allUnderWay.length === 0) continue;
    const timer =
      startWakeTimer && wake !== undefined ? startWakeTimer(Math.max(0, wake - app.clock.now())) : undefined;
    const timeIsUp = timer ? [timer.ended] : [];
    passes.ended(nameEndOfPass(app, []));
    try {
      await Promise.race([...allUnderWay, news, ...timeIsUp]);
    } finally {
      timer?.clear();
      // Whatever ended the wait, the work looks at the store again, or its caller does with what failed.
      passes.began();
    }
  }
  return ROOM;
}

function firstEffectOfEachStream(pending: readonly PendingEffect[]): PendingEffect[] {
  const seen = new Set<StreamId>();
  return pending.filter(({ stream }) => !seen.has(stream) && seen.add(stream));
}

function effectsToCarryOutNow(app: Application, disk: DiskReading, underWay: ReadonlyMap<StreamId, unknown>) {
  const now = app.clock.now();
  return app.store.transaction(async (tx) => {
    const open = await openIn(tx);
    const { effects, behind, takingNoPlace } = await readWhatMayGoOn(tx, open, underWay);
    const waiting = new Set(waitingForPlace(open, app.policy, now, new Set(underWay.keys()), takingNoPlace));
    return firstEffectOfEachStream(effects).filter(
      (each) =>
        !underWay.has(each.stream) &&
        !waiting.has(each.stream) &&
        !waitsForTurnInLine(each, behind) &&
        isDue(each, now) &&
        !waitsForDisk(disk, each),
    );
  });
}

/**
 * A stream waits for its runtime before a run, and a change waits for its reviewer, and both say
 * so in their state. Nothing when nothing waits.
 *
 * `looked` is the instant from which the work last looked for something to do: now, when nobody
 * says. Whoever worked meanwhile hands in the instant before that work, so an instant that came
 * while it worked is answered, and not taken for one that the work already saw.
 *
 * `seen` is what the last pass of the work saw of the disk, as `runUntilIdle` answers it: room, when
 * nobody says. The disk is not read again here. Room that came back since that pass would otherwise
 * leave what the pass held back with no wake at all, since the store says nothing of it. A short
 * disk is a wake only while something waits for it: a stream that may start, or an effect that is
 * due and starts work. With nothing to do, a full disk keeps nobody awake.
 */
export function nextWake(
  app: Pick<Application, "store" | "clock" | "policy" | "projects">,
  looked?: Instant,
  seen: DiskReading = ROOM,
  underWay: StreamsUnderWay = NOTHING_UNDER_WAY,
): Promise<Instant | undefined> {
  const now = app.clock.now();
  const since = looked ?? now;
  const short = seen.kind === "short";
  return app.store.transaction(async (tx) => {
    const open = await addNamedStreamsToSnapshots(tx, await openIn(tx), app.policy);
    const { effects, behind, takingNoPlace, isQueueStopped } = await readWhatMayGoOn(tx, open, underWay);
    // A hold that ended after the last pass looked for what to start is a wake now: without it,
    // the work would end with that stream still waiting for a runtime that already takes work.
    const startable = new Set(selectStartable(open, app.policy, now, takingNoPlace));
    const held = open.some(({ id, state }) => startable.has(id) && "hold" in state && state.hold);
    if (held && !short) return now;
    // What the short disk held back starts at the next look at it: never now, or the work would spin.
    const waitsForRoom = (each: PendingEffect) =>
      isDue(each, now) && waitsForDisk(seen, each) && !waitsForTurnInLine(each, behind);
    const rehearsals = (await readRehearsalsAhead(app, tx)).map(({ dueAt }) => dueAt);
    const heldBack =
      startable.size > 0 || effects.some(waitsForRoom) || rehearsals.some((dueAt) => dueAt <= now);
    const disk = short && heldBack ? [InstantSchema.parse(now + DISK_LOOK_AGAIN_MS)] : [];
    const released = nextRelease(open, since);
    const revisits = revisitsOf(app, open, isQueueStopped).map(({ at }) => at);
    const notices = await readNoticesOfStopsAhead(app, tx);
    const planned = [...revisits, ...rehearsals, ...notices].filter((instant) => instant > since);
    const retries = retriesIn(effects, since);
    const instants = [...(released === undefined ? [] : [released]), ...retries, ...planned, ...disk];
    return instants.length === 0 ? undefined : InstantSchema.parse(Math.min(...instants));
  });
}
