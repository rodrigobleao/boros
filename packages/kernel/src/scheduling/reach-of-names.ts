import type { StreamId } from "../shared/ids.ts";
import type { StreamState } from "../state/state.ts";

export type StreamInReach = { readonly state: StreamState; readonly comesAfter: readonly StreamId[] };

export type StreamsRead = ReadonlyMap<StreamId, StreamInReach>;

export type ReachOfNames = {
  readonly reached: ReadonlySet<StreamId>;
  readonly notRead: readonly StreamId[];
};

function listNextInReach({ state, comesAfter }: StreamInReach): readonly StreamId[] {
  return state.status === "divided" ? state.parts : comesAfter;
}

export function followNamesAndParts(names: readonly StreamId[], streamsRead: StreamsRead): ReachOfNames {
  const reached = new Set(names);
  const notRead: StreamId[] = [];
  for (const name of reached) {
    const stream = streamsRead.get(name);
    if (stream === undefined) notRead.push(name);
    else for (const next of listNextInReach(stream)) reached.add(next);
  }
  return { reached, notRead };
}
