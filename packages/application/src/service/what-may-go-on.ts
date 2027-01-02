import { readEachLogOnce, readUrgentStreams } from "../log/named-streams.ts";
import { type OpenStream, readOpenStreams } from "../log/open-streams.ts";
import { readWhatEntryLineHolds } from "../merge/entry-line.ts";
import { findWhatPausesHold, readPausedProjects } from "../orders/pauses-of-project.ts";
import { readStreamsHeldByOrders } from "../orders/streams-held-by-orders.ts";
import { type FinderOfStreamsLeftAtWork, NO_WORK_LEFT_OUTSIDE } from "../places/work-left-outside.ts";
import type { Application, WorkTransaction } from "../ports.ts";
import {
  findWhatStoppedQueuesHold,
  readStoppedQueues,
  type StreamsUnderWay,
} from "../queue/stopped-queue.ts";
import { parkOrResumeStreamsNamingOthers } from "../requests/after.ts";

export const NOTHING_UNDER_WAY: StreamsUnderWay = new Set();

export async function readWhatMayGoOn(
  tx: WorkTransaction,
  open: readonly OpenStream[],
  carriedHere: StreamsUnderWay,
  outside: FinderOfStreamsLeftAtWork = NO_WORK_LEFT_OUTSIDE,
) {
  const pending = await tx.pendingEffects();
  const readLog = readEachLogOnce(tx, open);
  const urgent = await readUrgentStreams(tx, open, readLog);
  const isAnyUrgent = open.some(({ id }) => urgent.has(id));
  const leftAtWork = (isAnyUrgent ? outside : NO_WORK_LEFT_OUTSIDE).findStreamsLeftAtWork(pending);
  const underWay: StreamsUnderWay = { has: (id) => carriedHere.has(id) || leftAtWork.has(id) };
  const isQueueStopped = await readStoppedQueues(tx, [...open, ...pending]);
  const held = findWhatStoppedQueuesHold(isQueueStopped, open, pending, underWay);
  const isPaused = await readPausedProjects(tx, [...open, ...pending]);
  const heldByPauses = findWhatPausesHold(isPaused, open, pending, underWay);
  const heldByLine = await readWhatEntryLineHolds(tx, open, pending, underWay, urgent);
  const heldByOrders = await readStreamsHeldByOrders(tx, open, readLog);
  return {
    pending,
    urgent,
    leftAtWork,
    atWork: new Set(open.map(({ id }) => id).filter((id) => underWay.has(id))),
    isQueueStopped,
    isPaused,
    behind: heldByLine.behind,
    takingNoPlace: new Set([
      ...heldByLine.streamsTakingNoPlace,
      ...held.streamsTakingNoPlace,
      ...heldByPauses.streamsTakingNoPlace,
      ...heldByOrders,
    ]),
    effects: pending.filter((each) =>
      [held, heldByLine, heldByPauses].every(({ effects }) => !effects.has(each)),
    ),
  };
}

export async function parkOrResumeStreamsNotPaused(
  app: Application,
  tx: WorkTransaction,
): Promise<OpenStream[]> {
  const open = await readOpenStreams(tx, app.troubles);
  const isPaused = await readPausedProjects(tx, open);
  const goingOn = await parkOrResumeStreamsNamingOthers(
    app,
    tx,
    open.filter((stream) => !isPaused(stream)),
  );
  const latest = new Map(goingOn.map((stream) => [stream.id, stream]));
  return open.map((stream) => latest.get(stream.id) ?? stream);
}
