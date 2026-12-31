import {
  findLastPartOfDivided,
  findUrgentStreams,
  type ReachOfNames,
  type StreamId,
  type StreamInReach,
  type StreamsRead,
} from "@boros/kernel";
import type { StoredEvent, WorkTransaction } from "../ports.ts";
import { type Log, logOf } from "./log.ts";

type OpeningThatMayName = { readonly type: string; readonly after?: readonly StreamId[] | undefined };

function applyEventToNamedStreams(names: readonly StreamId[], { body }: StoredEvent): readonly StreamId[] {
  switch (body.type) {
    case "AfterReplaced":
      return [...new Set(names.map((name) => (name === body.replaced ? body.replacement : name)))];
    default:
      return names;
  }
}

export function hasStreamStarted(history: readonly StoredEvent[]): boolean {
  return history.some(({ body }) => body.type === "PlanningStarted" || body.type === "RunStarted");
}

export function streamsNamedUntilFirstStart(history: readonly StoredEvent[]): readonly StreamId[] {
  const opening: OpeningThatMayName | undefined = history[0]?.body;
  if (hasStreamStarted(history)) return [];
  return history.reduce(applyEventToNamedStreams, opening?.after ?? []);
}

export type LogOfStream = Log & { readonly id: StreamId };
export type ReadLog = (id: StreamId) => Promise<Log>;

export function readEachLogOnce(
  tx: Pick<WorkTransaction, "eventsOf">,
  streamsRead: readonly LogOfStream[] = [],
): ReadLog {
  const logs = new Map<StreamId, Log>(streamsRead.map((stream) => [stream.id, stream]));
  return async (id) => {
    const log = logs.get(id) ?? (await logOf(tx, id));
    logs.set(id, log);
    return log;
  };
}

function placeLogInReach({ history, state }: Log): StreamInReach {
  return { state, comesAfter: streamsNamedUntilFirstStart(history) };
}

export async function readWholeReach(
  findReach: (streamsRead: StreamsRead) => ReachOfNames,
  readLog: ReadLog,
  readBefore: StreamsRead = new Map(),
): Promise<ReadonlySet<StreamId>> {
  const streamsRead = new Map(readBefore);
  for (;;) {
    const { reached, notRead } = findReach(streamsRead);
    if (notRead.length === 0) return reached;
    for (const id of notRead) streamsRead.set(id, placeLogInReach(await readLog(id)));
  }
}

export async function readUrgentStreams(
  tx: Pick<WorkTransaction, "wasUrgencyEverSaid">,
  streams: readonly LogOfStream[],
  readLog: ReadLog,
): Promise<ReadonlySet<StreamId>> {
  const streamsRead = new Map(streams.map((stream) => [stream.id, placeLogInReach(stream)]));
  const originals = new Set(streams.flatMap(({ state }) => state.part?.original ?? []));
  for (const original of originals) {
    if (!streamsRead.has(original) && (await tx.wasUrgencyEverSaid(original)))
      streamsRead.set(original, placeLogInReach(await readLog(original)));
  }
  return readWholeReach(findUrgentStreams, readLog, streamsRead);
}

export async function readStreamBehindName(name: StreamId, readLog: ReadLog): Promise<LogOfStream> {
  const { history, state } = await readLog(name);
  const lastPart = findLastPartOfDivided(state);
  if (lastPart === undefined) return { id: name, history, state };
  const ofLastPart = await readLog(lastPart);
  return { id: lastPart, history: ofLastPart.history, state: ofLastPart.state };
}

export async function readStreamsBehindNames(
  names: readonly StreamId[],
  readLog: ReadLog,
): Promise<LogOfStream[]> {
  const behindNames = new Map<StreamId, LogOfStream>();
  for (const name of names) {
    const stream = await readStreamBehindName(name, readLog);
    behindNames.set(stream.id, stream);
  }
  return [...behindNames.values()];
}
