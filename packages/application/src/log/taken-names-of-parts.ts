import { chooseFreeNamesOfParts, type StreamId, type StreamNames } from "@boros/kernel";
import type { WorkTransaction } from "../ports.ts";
import { logOf } from "./log.ts";

type EventReader = Pick<WorkTransaction, "eventsOf">;

async function keepNamesThatStreamsHave(tx: EventReader, names: readonly StreamId[]): Promise<StreamId[]> {
  const taken: StreamId[] = [];
  for (const name of names) {
    const { state } = await logOf(tx, name);
    if (state.status !== "absent") taken.push(name);
  }
  return taken;
}

export async function readTakenNamesOfParts(
  tx: EventReader,
  ownStream: StreamId,
  parts: number,
): Promise<StreamNames> {
  const existingStreams = new Set<StreamId>();
  for (;;) {
    const wanted = chooseFreeNamesOfParts({ ownStream, existingStreams }, parts);
    const taken = await keepNamesThatStreamsHave(tx, wanted);
    if (taken.length === 0) return { ownStream, existingStreams };
    for (const name of taken) existingStreams.add(name);
  }
}
