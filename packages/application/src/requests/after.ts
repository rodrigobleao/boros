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
import { handleCommand, systemCommandMeta } from "../log/handle-command.ts";
import { stoppedOf } from "../log/history.ts";
import { type Log, logOf } from "../log/log.ts";
import {
  type LogOfStream,
  type ReadLog,
  readStreamsBehindNames,
  streamsNamedUntilFirstStart,
} from "../log/named-streams.ts";
import type { Troubles } from "../log/troubles.ts";
import type { Application, Origin, StoredEvent, WorkTransaction } from "../ports.ts";

type ReadStream = StreamSnapshot & Log;
type NamedLog = NamedStream & Log;
type ReadNamed = (names: readonly StreamId[]) => Promise<readonly NamedLog[]>;
type Ended = Extract<Wait, { readonly kind: "ended" }>;
type Park = Extract<StoredEvent["body"], { readonly type: "StreamParked" }>;
type StreamWithNamed<Read> = { readonly stream: Read; readonly named: readonly LogOfStream[] };

function orderNamedBeforeNaming<Read extends ReadStream>(
  open: readonly StreamWithNamed<Read>[],
): StreamWithNamed<Read>[] {
  const byId = new Map(open.map((each) => [each.stream.id, each]));
  const met = new Set<StreamId>();
  const ordered: StreamWithNamed<Read>[] = [];
  const addAfterNamedStreams = (each: StreamWithNamed<Read>): void => {
    if (met.has(each.stream.id)) return;
    met.add(each.stream.id);
    for (const { id } of each.named) {
      const named = byId.get(id);
      if (named !== undefined) addAfterNamedStreams(named);
    }
    ordered.push(each);
  };
  for (const each of open) addAfterNamedStreams(each);
  return ordered;
}

function willBeTakenUpAgain(history: readonly StoredEvent[], policy: Policy): boolean {
  const stopped = stoppedOf(history);
  return stopped !== undefined && revisitAt(stopped, policy) !== undefined;
}

function sayWhetherTakenUpAgain({ id, history, state }: LogOfStream, policy: Policy): NamedLog {
  return { id, history, state, willBeTakenUpAgain: willBeTakenUpAgain(history, policy) };
}

function readOpenStreamsFirst(
  tx: Pick<WorkTransaction, "eventsOf">,
  open: ReadonlyMap<StreamId, Log>,
  troubles?: Troubles,
): ReadLog {
  return async (id) => open.get(id) ?? (await logOf(tx, id, troubles));
}

async function readStreamsWithNamed<Read extends ReadStream>(
  open: readonly Read[],
  readLog: ReadLog,
): Promise<StreamWithNamed<Read>[]> {
  const read: StreamWithNamed<Read>[] = [];
  for (const stream of open) {
    const names = streamsNamedUntilFirstStart(stream.history);
    read.push({ stream, named: await readStreamsBehindNames(names, readLog) });
  }
  return read;
}

export async function addNamedStreamsToSnapshots<Read extends ReadStream>(
  tx: Pick<WorkTransaction, "eventsOf">,
  open: readonly Read[],
  policy: Policy,
): Promise<Read[]> {
  const readLog = readOpenStreamsFirst(tx, new Map(open.map((stream) => [stream.id, stream])));
  return (await readStreamsWithNamed(open, readLog)).map(({ stream, named }) => ({
    ...stream,
    after: named.map((each) => sayWhetherTakenUpAgain(each, policy)),
  }));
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
  metBefore: readonly StreamId[] = [],
): Promise<Ended> {
  const met = [...metBefore, next.cameAfter];
  const namesInParkOfNext = named
    .filter(({ id, state }) => id === next.cameAfter && isParkedAsAfterEnded(state))
    .flatMap(({ history }) => lastParkAsList(history))
    .flatMap(({ cameAfter }) => cameAfter ?? [])
    .filter((name) => !met.includes(name));
  for (const name of namesInParkOfNext) {
    const behindNext = await readNamed([name]);
    const waitOfNext = waitOf(behindNext);
    if (waitOfNext.kind === "ended") return findRootOfChain(waitOfNext, behindNext, readNamed, met);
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
  const latest = new Map(open.map((stream) => [stream.id, stream]));
  const readLog = readOpenStreamsFirst(tx, latest, app.troubles);
  const readNamed: ReadNamed = async (names) =>
    (await readStreamsBehindNames(names, readLog)).map((each) => sayWhetherTakenUpAgain(each, app.policy));
  for (const { stream, named } of orderNamedBeforeNaming(await readStreamsWithNamed(open, readLog))) {
    const after = named.map((each) => sayWhetherTakenUpAgain(latest.get(each.id) ?? each, app.policy));
    const command = await commandThatFollowsWait(stream, after, readNamed);
    if (command === undefined) {
      latest.set(stream.id, { ...stream, after });
      continue;
    }
    await handleCommand(app, tx, systemCommandMeta(app, stream.origin), stream.id, command);
    latest.set(stream.id, { ...stream, ...(await logOf(tx, stream.id)), after });
  }
  return [...latest.values()];
}
