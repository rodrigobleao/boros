import type { StreamId } from "../shared/ids.ts";
import type { After } from "./plan.ts";

export function findFirstRefusedNameInAfter(
  after: After,
  ownStream: StreamId,
  existingStreams: ReadonlySet<StreamId>,
): StreamId | undefined {
  return after.find((name) => name === ownStream || !existingStreams.has(name));
}

function reachesStreamThroughNames(
  start: StreamId,
  sought: StreamId,
  namesOfNotStarted: ReadonlyMap<StreamId, readonly StreamId[]>,
): boolean {
  const reached = new Set([start]);
  for (const stream of reached) {
    for (const name of namesOfNotStarted.get(stream) ?? []) reached.add(name);
  }
  return reached.has(sought);
}

export function findNameInAfterReachingReplaced(
  after: After,
  replaced: StreamId,
  namesOfNotStarted: ReadonlyMap<StreamId, readonly StreamId[]>,
): StreamId | undefined {
  return after.find((name) => reachesStreamThroughNames(name, replaced, namesOfNotStarted));
}
