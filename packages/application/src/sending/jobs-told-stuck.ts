import {
  findChecksAwaitedBy,
  findJobsToldStuckInRound,
  type JobsToldStuck,
  type StreamId,
} from "@boros/kernel";
import type { LogOfStream } from "../log/named-streams.ts";
import type { Application, PendingEffect } from "../ports.ts";
import { nameRoundInLine } from "./name-of-round.ts";

function findRoundAwaitedBy(
  { id, state }: LogOfStream,
  pending: readonly PendingEffect[],
): PendingEffect | undefined {
  const awaited = findChecksAwaitedBy(state);
  return pending.find(
    ({ stream, effect }) => stream === id && effect.kind === "AwaitChecks" && effect.ask === awaited?.ask,
  );
}

export function findJobsToldStuckNow(
  { store, ids }: Pick<Application, "store" | "ids">,
  streams: readonly LogOfStream[],
): Promise<ReadonlyMap<StreamId, JobsToldStuck>> {
  return store.transaction(async (tx) => {
    const pending = await tx.pendingEffects();
    const jobsOfStreams = new Map<StreamId, JobsToldStuck>();
    for (const log of streams) {
      const round = findRoundAwaitedBy(log, pending);
      if (round === undefined) continue;
      const checks = await tx.checksOnTrunkOf(round.origin);
      if (checks.some(({ waiting }) => waiting.includes(round.id))) continue;
      const jobs = findJobsToldStuckInRound(log.history, nameRoundInLine({ ids }, round, checks));
      if (jobs) jobsOfStreams.set(log.id, jobs);
    }
    return jobsOfStreams;
  });
}
