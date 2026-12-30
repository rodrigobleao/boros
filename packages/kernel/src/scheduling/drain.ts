import type { StreamId } from "../shared/ids.ts";
import type { StreamState } from "../state/state.ts";

export type StreamThatMayBeHeld = { readonly id: StreamId; readonly hasStarted: boolean };

export type StreamInReach = { readonly state: StreamState; readonly comesAfter: readonly StreamId[] };

export type ReachOfDrain = {
  readonly reached: ReadonlySet<StreamId>;
  readonly notRead: readonly StreamId[];
};

function listNextInReach({ state, comesAfter }: StreamInReach): readonly StreamId[] {
  return state.status === "divided" ? state.parts : comesAfter;
}

export function followNamesOfDrain(
  names: readonly StreamId[],
  streamsRead: ReadonlyMap<StreamId, StreamInReach>,
): ReachOfDrain {
  const reached = new Set(names);
  const notRead: StreamId[] = [];
  for (const name of reached) {
    const stream = streamsRead.get(name);
    if (stream === undefined) notRead.push(name);
    else for (const next of listNextInReach(stream)) reached.add(next);
  }
  return { reached, notRead };
}

export function streamsHeldByDrains(
  streams: readonly StreamThatMayBeHeld[],
  reachOfEachDrain: readonly ReadonlySet<StreamId>[],
): StreamId[] {
  return streams
    .filter(({ id, hasStarted }) => !hasStarted && !reachOfEachDrain.every((reached) => reached.has(id)))
    .map(({ id }) => id);
}
