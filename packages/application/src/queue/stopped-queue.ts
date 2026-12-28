import type { Stopped, StreamId, StreamSnapshot } from "@boros/kernel";
import { workOf } from "../agent/work.ts";
import { logOf } from "../log/log.ts";
import type { Origin, PendingEffect, WorkTransaction } from "../ports.ts";
import { isQueueStopStanding } from "./queue-stop.ts";

type OfProject = { readonly origin: Origin };

type StreamOfProject = StreamSnapshot & OfProject;

export type IsQueueStopped = (stream: OfProject) => boolean;

export type StreamsUnderWay = Pick<ReadonlySet<StreamId>, "has">;

export type HeldByStoppedQueues = {
  readonly streamsTakingNoPlace: readonly StreamId[];
  readonly effects: ReadonlySet<PendingEffect>;
};

function nameProjectWithOrganization({ origin: { organization, project } }: OfProject): string {
  return JSON.stringify([organization, project]);
}

export async function readStoppedQueues(
  tx: Pick<WorkTransaction, "queueStopsOf">,
  streams: readonly OfProject[],
): Promise<IsQueueStopped> {
  const projects = new Map(streams.map((stream) => [nameProjectWithOrganization(stream), stream.origin]));
  const stopped = new Set<string>();
  for (const [name, origin] of projects) {
    const stops = await tx.queueStopsOf(origin);
    if (stops.some(isQueueStopStanding)) stopped.add(name);
  }
  return (stream) => stopped.has(nameProjectWithOrganization(stream));
}

function reachesSetupOrGates(pending: PendingEffect): boolean {
  return workOf(pending).some(({ kind }) => kind === "gates");
}

export function findWhatStoppedQueuesHold(
  isQueueStopped: IsQueueStopped,
  open: readonly StreamOfProject[],
  pending: readonly PendingEffect[],
  underWay: StreamsUnderWay,
): HeldByStoppedQueues {
  const effects = pending.filter((each) => reachesSetupOrGates(each) && isQueueStopped(each));
  const notUnderWay = effects.filter(({ stream }) => !underWay.has(stream)).map(({ stream }) => stream);
  const ready = open.filter((stream) => stream.state.status === "ready" && isQueueStopped(stream));
  const stopping = new Set(open.filter(({ state }) => state.status === "stopping").map(({ id }) => id));
  return {
    streamsTakingNoPlace: [...ready.map(({ id }) => id), ...notUnderWay],
    effects: new Set(effects.filter(({ stream }) => !stopping.has(stream))),
  };
}

export async function isHeldByStoppedQueue(
  tx: Pick<WorkTransaction, "queueStopsOf" | "eventsOf">,
  pending: PendingEffect,
): Promise<boolean> {
  if (!reachesSetupOrGates(pending)) return false;
  const isQueueStopped = await readStoppedQueues(tx, [pending]);
  return isQueueStopped(pending) && (await logOf(tx, pending.stream)).state.status !== "stopping";
}

export function isRevisitHeldByStoppedQueue(
  isQueueStopped: IsQueueStopped,
  stream: OfProject,
  { reason }: Pick<Stopped, "reason">,
): boolean {
  return reason === "could_not_run" && isQueueStopped(stream);
}
