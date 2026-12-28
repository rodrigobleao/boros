import { findCauseSharedByLastFailures, isCouldNotRun, type StreamId } from "@boros/kernel";
import { type PlacedEvent, START_OF_LOG } from "../log/cursor.ts";
import { logOf } from "../log/log.ts";
import type { Application, Origin, WorkTransaction } from "../ports.ts";
import { hasFailedAgainSinceTakenUp, tellFailureAsStopKeepsIt } from "./cause-of-queue-stop.ts";
import { findOrOpenOwnWork } from "./own-work-for-stop.ts";
import { type EndOfQueueStop, type QueueStop, QueueStopSchema } from "./queue-stop.ts";

type Recorder = Pick<Application, "clock" | "ids" | "policy" | "projects" | "startConditions">;

function listEndsUnlessOneStands(stops: readonly QueueStop[]): EndOfQueueStop[] | undefined {
  const ends: EndOfQueueStop[] = [];
  for (const { ended } of stops) {
    if (!ended) return undefined;
    ends.push(ended);
  }
  return ends;
}

async function findStreamsFailingByTheirWork(
  { ids }: Recorder,
  tx: WorkTransaction,
  log: readonly PlacedEvent[],
  stops: readonly QueueStop[],
): Promise<ReadonlySet<StreamId>> {
  const failures = log.filter(({ event }) => isCouldNotRun(event.body));
  const lastOfEachStream = new Map(failures.map(({ event }) => [event.meta.stream, event]));
  const found = new Set<StreamId>();
  for (const [stream, failure] of lastOfEachStream) {
    const { history } = await logOf(tx, stream);
    if (hasFailedAgainSinceTakenUp(ids, history, failure, stops)) found.add(stream);
  }
  return found;
}

export async function stopQueueWhenCauseIsShared(
  app: Recorder,
  tx: WorkTransaction,
  origin: Origin,
): Promise<void> {
  const stops = await tx.queueStopsOf(origin);
  const ends = listEndsUnlessOneStands(stops);
  if (!ends) return;
  const afterCursor = ends.at(-1)?.cursor ?? START_OF_LOG;
  const mostEventsThereCanBe = await tx.lastCursor();
  const log = await tx.eventsAfter(origin, afterCursor, mostEventsThereCanBe);
  const cause = findCauseSharedByLastFailures(
    log.map(({ cursor, event }) => ({ cursor, event: tellFailureAsStopKeepsIt(event) })),
    {
      afterCursor,
      streamsLeftOut: await findStreamsFailingByTheirWork(app, tx, log, stops),
      setupCommands: new Set(app.projects.find(origin.project)?.setup.map(({ name }) => name)),
    },
  );
  if (!cause) return;
  const stop = QueueStopSchema.parse({ id: app.ids.next(), ...origin, ...cause, since: app.clock.now() });
  const ownStream = await findOrOpenOwnWork(app, tx, stop);
  await tx.recordQueueStop({ ...stop, ownStream });
}
