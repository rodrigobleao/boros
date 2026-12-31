import type { StreamId } from "../shared/ids.ts";

export type StreamThatMayBeHeld = { readonly id: StreamId; readonly hasStarted: boolean };

export function streamsHeldByDrains(
  streams: readonly StreamThatMayBeHeld[],
  reachOfEachDrain: readonly ReadonlySet<StreamId>[],
): StreamId[] {
  return streams
    .filter(({ id, hasStarted }) => !hasStarted && !reachOfEachDrain.every((reached) => reached.has(id)))
    .map(({ id }) => id);
}
