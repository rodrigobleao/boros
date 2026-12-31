import type { StreamId } from "../shared/ids.ts";
import { isUnfinished, isUrgent } from "../state/state.ts";
import {
  followNamesAndParts,
  type ReachOfNames,
  type StreamInReach,
  type StreamsRead,
} from "./reach-of-names.ts";

function keepNamesOnlyWhileUnfinished(stream: StreamInReach): StreamInReach {
  return isUnfinished(stream.state) ? stream : { ...stream, comesAfter: [] };
}

export function findUrgentStreams(streamsRead: StreamsRead): ReachOfNames {
  const read = [...streamsRead];
  const saidUrgent = read.filter(([, { state }]) => isUrgent(state)).map(([id]) => id);
  const waiting = new Map(read.map(([id, stream]) => [id, keepNamesOnlyWhileUnfinished(stream)]));
  const { reached, notRead } = followNamesAndParts(saidUrgent, waiting);
  const isInTrunk = (id: StreamId) => streamsRead.get(id)?.state.status === "merged";
  return { reached: new Set([...reached].filter((id) => !isInTrunk(id))), notRead };
}
