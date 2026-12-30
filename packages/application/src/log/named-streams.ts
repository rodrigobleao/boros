import { findLastPartOfDivided, type StreamId } from "@boros/kernel";
import type { StoredEvent } from "../ports.ts";
import type { Log } from "./log.ts";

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
