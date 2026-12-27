import {
  type Actor,
  AfterSchema,
  type CommandId,
  CommandIdSchema,
  type CommandMeta,
  type Instant,
  IntentSchema,
  PlanSchema,
  type RunUsage,
  type StreamId,
  StreamIdSchema,
  type StreamState,
  TierSchema,
} from "@boros/kernel";
import { z } from "zod";
import { readDisk } from "./disk.ts";
import { leaveOutProcessesEnded } from "./events-left-out.ts";
import type { CommandResult } from "./handle-command.ts";
import { originOf, sessionsOf, usageOf } from "./history.ts";
import { startOfLastDays } from "./last-days.ts";
import { type Log, logOf } from "./log.ts";
import type { Look } from "./look.ts";
import { openStreamOfRequest, type RequestResult } from "./open-request.ts";
import type { Application, Awaitable, StoredEvent, WorkTransaction } from "./ports.ts";
import { endWhatEndedWorkLeft } from "./processes-left.ts";
import type { ProjectConfig } from "./project.ts";
import type { QueueStop } from "./queue-stop.ts";
import { reportOf, type WorkReport } from "./report.ts";
import { type AskedOutside, commandOf, type Resting } from "./request.ts";
import { nextWake, type Passes, runUntilIdle, type WakeTimers } from "./run.ts";
import { type Steering, steer } from "./steer.ts";
import { summaryOf, type WorkSummary } from "./summary.ts";
import { readQueuesOfProjects } from "./tell-stopped-queues.ts";
import { saidBy } from "./troubles.ts";
import { stopStrays } from "./work.ts";

/**
 * The front of the application: what an entry point does for whoever asks. The command line, the
 * API and the inbox say who asks and of which project. Everything else is decided here, once: the
 * envelope of a command, which streams a project reaches, how far back a number of days looks,
 * and the order in which boros works.
 */

/**
 * A request for work: what is wanted and, for whoever already knows them, the steps. It is the
 * same request wherever it is asked.
 */
export const WorkRequestSchema = z.strictObject({
  intent: IntentSchema,
  /** The steps to carry out. Left out, boros plans them. */
  steps: PlanSchema.optional(),
  /** A name for the stream, chosen by whoever asks. Left out, boros names it. */
  stream: StreamIdSchema.optional(),
  /** Up to which tier, T0 to T3, the change enters the trunk by itself. Left out, the policy says. */
  autonomy: TierSchema.optional(),
  after: AfterSchema.optional(),
  replaces: StreamIdSchema.optional(),
});
export type WorkRequest = z.infer<typeof WorkRequestSchema>;

/** Who asks at an entry point, and of which project. boros asks at none: a request of its own is the system's. */
export type Asker = {
  readonly project: ProjectConfig;
  readonly actor: Exclude<Actor, { readonly kind: "system" }>;
};
type Requester = { readonly project: ProjectConfig; readonly actor: Actor };

/**
 * What makes asking twice the same as asking once: a key that whoever asks chose, and the way to
 * make an id from a text, the same id for the same text. The entry point hands that in, since the
 * application computes no digest.
 */
export type Once = { readonly key: string; readonly digest: (text: string) => string };

/** What an id made from a key is for, which is part of the id: the stream of a request, and its command. */
const STREAM_PURPOSE = "stream";
const COMMAND_PURPOSE = "command";

/** The word of each order, which is part of the id that a key gives it: one key is one order of one kind. */
const WORDS = { CancelStream: "cancel", ResumeStream: "resume", AuthorizeStream: "authorize" } as const;

type Recorder = Pick<Application, "clock" | "ids" | "policy">;
/** Whoever reads the streams. One that has where to tell a trouble tells of a log that cannot be read. */
type Reader = Pick<Application, "store"> & Partial<Pick<Application, "troubles">>;

/**
 * An id for something that is asked: a new one, or with a key the one that the same key always
 * gives. The key of one asker never meets the key of another, and a key used in one project never
 * meets the same key in another.
 */
function idFor(app: Recorder, asker: Asker, once: Once | undefined, purpose: string): string {
  if (!once) return app.ids.next();
  return once.digest(JSON.stringify([purpose, asker.project.id, asker.actor.id, once.key]));
}

/** The envelope of a command of whoever asks: the one place where it is written. */
function envelopeOf(app: Recorder, asker: Requester, id: CommandId): CommandMeta {
  return {
    id,
    organization: asker.project.organization,
    project: asker.project.id,
    actor: asker.actor,
    issuedAt: app.clock.now(),
  };
}

/**
 * Takes a request to the stream it names, inside a transaction, as the command of the id given.
 * Whoever brings a request records it here, so a request becomes a command in one place.
 */
export async function recordRequest(
  app: Recorder,
  tx: WorkTransaction,
  asker: Requester,
  command: CommandId,
  request: WorkRequest & Resting & AskedOutside & { readonly stream: StreamId },
): Promise<RequestResult> {
  const { stream, after, replaces } = request;
  const envelope = envelopeOf(app, asker, command);
  const opening = commandOf(request, asker.actor);
  return openStreamOfRequest(app, tx, envelope, { stream, command: opening, after, replaces });
}

/** What became of a request: the stream it is, by the name it brought or the one boros gave it. */
export type Asked = { readonly stream: StreamId; readonly result: RequestResult };

/**
 * Asks for work in a project. The request becomes a stream: planned by boros when it brings no
 * steps, ready to start when it does. A name that a stream already has is `rejected`, or `refused`
 * when that stream is of another project. With `once`, the same request asked twice is the same
 * command to the same stream, and the second time is a `duplicate`.
 */
export async function askForWork(
  app: Application,
  asker: Asker,
  request: WorkRequest,
  once?: Once,
): Promise<Asked> {
  const stream = request.stream ?? StreamIdSchema.parse(idFor(app, asker, once, STREAM_PURPOSE));
  const command = CommandIdSchema.parse(idFor(app, asker, once, COMMAND_PURPOSE));
  const result = await app.store.transaction((tx) =>
    recordRequest(app, tx, asker, command, { ...request, stream }),
  );
  return { stream, result };
}

/**
 * Tells a stream of a project what whoever answers for it says: stop, go on, or enter the trunk.
 * A stream that is not one of this project is not found: the answer is `refused`, and nothing is
 * recorded. With `once`, the same order sent twice is taken once.
 */
export async function tellStream(
  app: Application,
  asker: Asker,
  stream: StreamId,
  order: Steering,
  once?: Once,
): Promise<CommandResult> {
  if (!(await streamOf(app, asker.project, stream))) return { kind: "refused" };
  const id = CommandIdSchema.parse(idFor(app, asker, once, `${WORDS[order.type]} ${stream}`));
  return steer(app, envelopeOf(app, asker, id), stream, order);
}

/**
 * A stream as its events tell it. It is made from them at each reading, so it never says what the
 * log does not.
 */
export type StreamReading = {
  readonly id: StreamId;
  /** Every event of the stream, in order. There is at least one. */
  readonly history: readonly StoredEvent[];
  readonly state: StreamState;
  /** How many sessions of an agent the stream had that are over, and what they consumed. */
  readonly sessions: number;
  readonly usage: RunUsage;
  readonly createdAt: Instant;
  readonly updatedAt: Instant;
};

/**
 * What each log tells of its stream. A log with no event that was read is of no stream that
 * anything is known of, and tells nothing. One that could be read only to an event tells what the
 * events before that one do, and its state says that the log makes no sense.
 */
function readingsOf(logs: readonly Log[]): StreamReading[] {
  return logs.flatMap(({ history, state }) => {
    const [first, ...later] = history;
    if (!first) return [];
    // The last event of a stream that has one event is its first.
    const last = leaveOutProcessesEnded(later).at(-1) ?? first;
    const told = { state, sessions: sessionsOf(history), usage: usageOf(history) };
    const times = { createdAt: first.meta.occurredAt, updatedAt: last.meta.occurredAt };
    return [{ id: first.meta.stream, history, ...told, ...times }];
  });
}

/** Whether a stream is one of a project: its first event says where it belongs. */
function isOf(project: ProjectConfig, { history }: StreamReading): boolean {
  const origin = originOf(history);
  return origin?.organization === project.organization && origin.project === project.id;
}

/** One stream of a project. A stream with no events, or one of another project, is not found: nothing. */
export async function streamOf(
  app: Reader,
  project: ProjectConfig,
  stream: StreamId,
): Promise<StreamReading | undefined> {
  const [reading] = readingsOf([await app.store.transaction((tx) => logOf(tx, stream, app.troubles))]);
  return reading && isOf(project, reading) ? reading : undefined;
}

/**
 * The streams of a project, in the order they were created. One whose log cannot be read is among
 * them as far as it was read, and stops the reading of no other.
 */
export function streamsOf(app: Reader, project: ProjectConfig): Promise<StreamReading[]> {
  const origin = { organization: project.organization, project: project.id };
  return app.store.transaction(async (tx) => {
    const logs: Log[] = [];
    for (const stream of await tx.streamsOf(origin)) logs.push(await logOf(tx, stream, app.troubles));
    return readingsOf(logs);
  });
}

export function listStandingQueueStops(app: Pick<Application, "store" | "projects">): Promise<QueueStop[]> {
  return app.store.transaction(async (tx) => {
    const queues = await readQueuesOfProjects(app, tx);
    return queues.flatMap(({ stop }) => stop ?? []);
  });
}

async function historiesOf(app: Reader, project: ProjectConfig): Promise<(readonly StoredEvent[])[]> {
  return (await streamsOf(app, project)).map((reading) => reading.history);
}

/** The looks at a project that boros took by itself, in the order they were recorded. */
function looksOf(app: Reader, project: ProjectConfig): Promise<Look[]> {
  const origin = { organization: project.organization, project: project.id };
  return app.store.transaction((tx) => tx.looksOf(origin));
}

/** How the work of a project went, over the last days when a number of them is given. */
export async function reportOn(
  app: Pick<Application, "store" | "clock" | "policy">,
  project: ProjectConfig,
  days?: number,
): Promise<WorkReport> {
  const now = app.clock.now();
  const since = days === undefined ? undefined : startOfLastDays(now, days);
  const histories = await historiesOf(app, project);
  return reportOf(histories, since, app.policy.routes.compete.length, await looksOf(app, project));
}

/** What boros did in a project over the last days, for a person to read. */
export async function summaryOver(
  app: Pick<Application, "store" | "clock">,
  project: ProjectConfig,
  days: number,
): Promise<WorkSummary> {
  const now = app.clock.now();
  const histories = await historiesOf(app, project);
  const records = await app.store.transaction((tx) => tx.installationRecords());
  return summaryOf(histories, startOfLastDays(now, days), now, await looksOf(app, project), records);
}

/** What an entry point hands to the work: the application has no timer, and does not know when to end. */
export type Shift = WakeTimers & {
  /**
   * Called once, when what a boros that died left under way is ended and before any work: here
   * the entry point reads what is asked of the projects outside boros, and opens its door.
   */
  readonly before: () => Awaitable<unknown>;
  /**
   * Called each time nothing is left to do now, with how long it is until there is work again by
   * itself: nothing, when only something new brings work. It waits, and answers whether to work
   * again. `false` is being told to stop.
   */
  readonly wait: (ms: number | undefined) => Awaitable<boolean>;
  /**
   * Answers a promise that settles the next time something is asked from outside: the entry point
   * raises it after a command that it took, and after its inbox took a request in. Work that is
   * under way then looks at once at what is new, and what was asked of one stream does not wait
   * for the work of another to end. Without it, what is asked meanwhile waits for an effect to end.
   */
  readonly asked?: () => Promise<unknown>;
  /**
   * Called each time nothing is left to do now, once the work ended well and before the wait: no
   * effect is carried out meanwhile, so here the entry point does what must meet no work, as giving
   * back the folders of streams that stopped long ago. It answers the instant from which it wants to
   * be called again, when it does, and the wait is no longer than until then.
   */
  readonly whenIdle?: () => Awaitable<Instant | undefined>;
  /**
   * What a failure of the work does. Left out, it ends the work, with what failed. With `goesOn`
   * it is told as a trouble of the work, and the work goes on to the next wait: for a boros that
   * serves, which a failure must not end.
   */
  readonly afterFailure?: "ends" | "goesOn";
  /**
   * Told when each pass of the work begins and ends, and when nothing is left to do: for an entry
   * point that watches whether its work is stuck. A pass that failed ends too, but after work that
   * failed nothing left to do is not said: an effect may still be going.
   */
  readonly passes?: Passes;
};

/** What the troubles of the work are about: the working of this boros, whatever the stream. */
const THE_WORK = "the work";

/** The first of the instants that are given, or nothing when none is. */
function earliest(...instants: (Instant | undefined)[]): number | undefined {
  const given = instants.filter((instant) => instant !== undefined);
  return given.length === 0 ? undefined : Math.min(...given);
}

/**
 * Works until it is told to stop, as the one boros of its store. The order is the same for every
 * entry point: what a boros that died left under way is ended, the entry point gets its moment,
 * and then boros works until nothing is left to do now, waits as it is handed, and works again.
 * What waits for a runtime on hold, for the next try of an effect, or for room on the disk of the
 * data folder is taken up again by itself: `nextWake` says when to look.
 */
export async function workUntilTold(app: Application, shift: Shift): Promise<void> {
  await stopStrays(app);
  await endWhatEndedWorkLeft(app);
  await shift.before();
  for (;;) {
    shift.passes?.began();
    let round: Round;
    try {
      round = await lookOnce(app, shift);
    } finally {
      shift.passes?.ended();
    }
    if (round.settled) shift.passes?.idle();
    if (!(await shift.wait(round.waitMs))) return;
  }
}

/** What one look at the work found: how long to wait, and whether its work ended well, with nothing left under way. */
type Round = { readonly waitMs: number | undefined; readonly settled: boolean };

/** One look at the work: it is carried out until nothing is left to do now. */
async function lookOnce(app: Application, shift: Shift): Promise<Round> {
  const wrong: string[] = [];
  const keepFailureOrRethrow = (failure: unknown): undefined => {
    if (shift.afterFailure !== "goesOn") throw failure;
    wrong.push(saidBy(failure));
  };
  // Read before the work: a runtime that takes work again while the work looks elsewhere is then not slept through.
  const since = app.clock.now();
  let settled = false;
  // Work that failed may have left an effect going: only work that ended well has nothing left to do,
  // and only then does the entry point get its idle moment.
  const work = runUntilIdle(app, shift.asked, shift.passes, shift.startWakeTimer);
  const idle = work.then(() => {
    settled = true;
    return shift.whenIdle?.();
  });
  const again = await idle.catch(keepFailureOrRethrow);
  // What the work last saw of the disk, which nothing in the store keeps. Work that failed told nothing, and the disk as it is now is all there is.
  const seen = await work.catch(() => readDisk(app));
  const wake = earliest(await nextWake(app, since, seen).catch(keepFailureOrRethrow), again);
  // Told each time, also when nothing failed: that is how a trouble of the work is known to be over.
  app.troubles.tell(THE_WORK, wrong);
  return { waitMs: wake === undefined ? undefined : Math.max(0, wake - app.clock.now()), settled };
}
