import type { Instant, RunUsage, StreamId, StreamState } from "@boros/kernel";
import { leaveOutEventsBesideWork } from "../log/events-left-out.ts";
import { sessionsOf, usageOf } from "../log/history.ts";
import { type Log, logOf } from "../log/log.ts";
import type { Troubles } from "../log/troubles.ts";
import { listWhatWaitsForOwner } from "../notifications/waiting-for-owner.ts";
import type { Application, StoredEvent, WorkTransaction } from "../ports.ts";
import { originOfProject } from "../project/origin-of-project.ts";
import type { ProjectConfig } from "../project/project.ts";

export type StreamReading = {
  readonly id: StreamId;
  readonly history: readonly StoredEvent[];
  readonly state: StreamState;
  readonly sessions: number;
  readonly usage: RunUsage;
  readonly createdAt: Instant;
  readonly updatedAt: Instant;
};

export function tellWhatLogsHold(logs: readonly Log[]): StreamReading[] {
  return logs.flatMap(({ history, state }) => {
    const [first, ...later] = history;
    if (!first) return [];
    const last = leaveOutEventsBesideWork(later).at(-1) ?? first;
    const told = { state, sessions: sessionsOf(history), usage: usageOf(history) };
    const times = { createdAt: first.meta.occurredAt, updatedAt: last.meta.occurredAt };
    return [{ id: first.meta.stream, history, ...told, ...times }];
  });
}

export async function readStreamsOfProject(
  tx: WorkTransaction,
  project: ProjectConfig,
  troubles: Troubles | undefined,
): Promise<StreamReading[]> {
  const logs: Log[] = [];
  for (const stream of await tx.streamsOf(originOfProject(project))) {
    logs.push(await logOf(tx, stream, troubles));
  }
  return tellWhatLogsHold(logs);
}

export function readStreamsAndWhatWaits(
  app: Pick<Application, "store" | "policy"> & Partial<Pick<Application, "troubles">>,
  project: ProjectConfig,
) {
  return app.store.transaction(async (tx) => {
    const readings = await readStreamsOfProject(tx, project, app.troubles);
    const waiting = await listWhatWaitsForOwner(tx, project, {
      streams: readings.map(({ id }) => id),
      policy: app.policy,
      logsAlreadyRead: new Map(readings.map((reading) => [reading.id, reading])),
    });
    return { histories: readings.map(({ history }) => history), waiting };
  });
}
