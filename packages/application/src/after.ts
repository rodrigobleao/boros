import {
  isParkedAsAfterEnded,
  type NamedStream,
  type Policy,
  revisitAt,
  type StreamCommand,
  type StreamId,
  type StreamSnapshot,
  type Wait,
  waitOf,
} from "@boros/kernel";
import { systemCommandMeta } from "./dispatch.ts";
import { handleCommand } from "./handle-command.ts";
import { stoppedOf } from "./history.ts";
import { type Log, logOf } from "./log.ts";
import type { Application, Origin, StoredEvent, WorkTransaction } from "./ports.ts";
import type { Troubles } from "./troubles.ts";

type ReadStream = StreamSnapshot & Log;
type NamedLog = NamedStream & Log;
type ReadNamed = (names: readonly StreamId[]) => Promise<readonly NamedLog[]>;
type Ended = Extract<Wait, { readonly kind: "ended" }>;
type Park = Extract<StoredEvent["body"], { readonly type: "StreamParked" }>;

type OpeningThatMayName = { readonly type: string; readonly after?: readonly StreamId[] | undefined };

function streamsNamedUntilFirstStart(history: readonly StoredEvent[]): readonly StreamId[] {
  const opening: OpeningThatMayName | undefined = history[0]?.body;
  const started = history.some(({ body }) => body.type === "PlanningStarted" || body.type === "RunStarted");
  return started ? [] : (opening?.after ?? []);
}

function willBeTakenUpAgain(history: readonly StoredEvent[], policy: Policy): boolean {
  const stopped = stoppedOf(history);
  return stopped !== undefined && revisitAt(stopped, policy) !== undefined;
}

async function readNamedStreams(
  tx: Pick<WorkTransaction, "eventsOf">,
  names: readonly StreamId[],
  open: ReadonlyMap<StreamId, Log>,
  policy: Policy,
  troubles?: Troubles,
): Promise<NamedLog[]> {
  const named: NamedLog[] = [];
  for (const id of names) {
    const { history, state } = open.get(id) ?? (await logOf(tx, id, troubles));
    named.push({ id, history, state, willBeTakenUpAgain: willBeTakenUpAgain(history, policy) });
  }
  return named;
}

export async function addNamedStreamsToSnapshots<Read extends ReadStream>(
  tx: Pick<WorkTransaction, "eventsOf">,
  open: readonly Read[],
  policy: Policy,
): Promise<Read[]> {
  const byId = new Map(open.map((stream) => [stream.id, stream]));
  const snapshots: Read[] = [];
  for (const stream of open) {
    const names = streamsNamedUntilFirstStart(stream.history);
    snapshots.push({ ...stream, after: await readNamedStreams(tx, names, byId, policy) });
  }
  return snapshots;
}

function lastParkAsList(history: readonly StoredEvent[]): readonly Park[] {
  return history.flatMap(({ body }) => (body.type === "StreamParked" ? [body] : [])).slice(-1);
}

function waitKeepingNameOfPark(named: readonly NamedStream[], park: Park | undefined): Wait {
  const waitOnNameOfPark = waitOf(named.filter(({ id }) => id === park?.cameAfter));
  return waitOnNameOfPark.kind === "ended" ? waitOnNameOfPark : waitOf(named);
}

async function findRootOfChain(
  next: Ended,
  named: readonly NamedLog[],
  readNamed: ReadNamed,
): Promise<Ended> {
  const namesInParkOfNext = named
    .filter(({ id, state }) => id === next.cameAfter && isParkedAsAfterEnded(state))
    .flatMap(({ history }) => lastParkAsList(history))
    .flatMap(({ cameAfter }) => cameAfter ?? []);
  for (const name of namesInParkOfNext) {
    const behindNext = await readNamed([name]);
    const waitOfNext = waitOf(behindNext);
    if (waitOfNext.kind === "ended") return findRootOfChain(waitOfNext, behindNext, readNamed);
  }
  return next;
}

async function commandThatFollowsWait(
  { history, state }: Log,
  named: readonly NamedLog[],
  readNamed: ReadNamed,
): Promise<StreamCommand | undefined> {
  const isParkedByWait = isParkedAsAfterEnded(state);
  const [park] = isParkedByWait ? lastParkAsList(history) : [];
  const wait = waitKeepingNameOfPark(named, park);
  if (wait.kind !== "ended") return isParkedByWait ? { type: "ResumeStream" } : undefined;
  const { cameAfter, how } = wait;
  const root = await findRootOfChain(wait, named, readNamed);
  const isRootOfPark = root.cameAfter === (park?.chainRoot ?? cameAfter);
  if (park?.cameAfter === cameAfter && isRootOfPark) return undefined;
  return { type: "AfterEnded", cameAfter, how, chainRoot: { id: root.cameAfter, how: root.how } };
}

export async function parkOrResumeStreamsNamingOthers<Read extends ReadStream & { readonly origin: Origin }>(
  app: Pick<Application, "clock" | "ids" | "policy" | "troubles">,
  tx: WorkTransaction,
  open: readonly Read[],
): Promise<Read[]> {
  const settled = new Map<StreamId, Read>();
  const readNamed = (names: readonly StreamId[]) =>
    readNamedStreams(tx, names, settled, app.policy, app.troubles);
  for (const stream of open) {
    const after = await readNamed(streamsNamedUntilFirstStart(stream.history));
    const command = await commandThatFollowsWait(stream, after, readNamed);
    if (command === undefined) {
      settled.set(stream.id, { ...stream, after });
      continue;
    }
    await handleCommand(app, tx, systemCommandMeta(app, stream.origin), stream.id, command);
    settled.set(stream.id, { ...stream, ...(await logOf(tx, stream.id)), after });
  }
  return [...settled.values()];
}
