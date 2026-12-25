import type { StreamId } from "../shared/ids.ts";
import type { After } from "./plan.ts";

export function findFirstRefusedNameInAfter(
  after: After,
  ownStream: StreamId,
  existingStreams: ReadonlySet<StreamId>,
): StreamId | undefined {
  return after.find((name) => name === ownStream || !existingStreams.has(name));
}
