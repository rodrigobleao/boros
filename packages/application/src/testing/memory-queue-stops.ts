import type { Origin } from "../ports.ts";
import {
  isAnotherQueueStopStanding,
  isQueueStopStanding,
  type QueueStop,
  type QueueStopKeeper,
  QueueStopSchema,
} from "../queue/queue-stop.ts";

function isStopOfProject(stop: QueueStop, { organization, project }: Origin): boolean {
  return stop.organization === organization && stop.project === project;
}

function readQueueStop(stop: QueueStop): QueueStop[] {
  const parsed = QueueStopSchema.safeParse(stop);
  return parsed.success ? [parsed.data] : [];
}

export function keepQueueStopsIn(tables: { queueStops: readonly QueueStop[] }): QueueStopKeeper {
  const queueStopsOf = (origin: Origin) =>
    tables.queueStops.filter((stop) => isStopOfProject(stop, origin)).flatMap(readQueueStop);
  const isRecordOfSameStop = (known: QueueStop, stop: QueueStop) =>
    isStopOfProject(known, stop) && known.id === stop.id;
  return {
    queueStopsOf,
    recordQueueStop: (stop) => {
      if (isAnotherQueueStopStanding(stop, queueStopsOf(stop))) return;
      if (tables.queueStops.some((known) => isRecordOfSameStop(known, stop))) return;
      tables.queueStops = [...tables.queueStops, stop];
    },
    replaceQueueStop: (stop) => {
      if (isQueueStopStanding(stop) && isAnotherQueueStopStanding(stop, queueStopsOf(stop))) return;
      tables.queueStops = tables.queueStops.map((known) => (isRecordOfSameStop(known, stop) ? stop : known));
    },
  };
}
