import {
  type NamedStream,
  type Policy,
  revisitAt,
  type StreamId,
  type StreamSnapshot,
  waitOf,
} from "@boros/kernel";
import { systemCommandMeta } from "./dispatch.ts";
import { handleCommand } from "./handle-command.ts";
import { stoppedOf } from "./history.ts";
import { type Log, logOf } from "./log.ts";
import type { Application, Origin, StoredEvent, WorkTransaction } from "./ports.ts";
import type { Troubles } from "./troubles.ts";

type ReadStream = StreamSnapshot & Log;

type OpeningThatMayName = { readonly type: string; readonly after?: readonly StreamId[] | undefined };

function streamsNamedUntilFirstStart(history: readonly StoredEvent[]): readonly StreamId[] {
  const opening: OpeningThatMayName | undefined = history[0]?.body;
  const started = history.some(({ body }) => body.type === "PlanningStarted" || body.type === "RunStarted");
  return started ? [] : (opening?.after ?? []);
}

function willBeTakenUpAgain(history: readonly StoredEvent[], policy: Policy): boolean {
  const stopped = stoppedOf(history);
  return stopped !== undefined && revisitAt(stopped, policy) !== undefined;
}

async function readNamedStreams(
  tx: Pick<WorkTransaction, "eventsOf">,
  names: readonly StreamId[],
  open: ReadonlyMap<StreamId, Log>,
  policy: Policy,
  troubles?: Troubles,
): Promise<NamedStream[]> {
  const named: NamedStream[] = [];
  for (const id of names) {
    const { history, state } = open.get(id) ?? (await logOf(tx, id, troubles));
    named.push({ id, state, willBeTakenUpAgain: willBeTakenUpAgain(history, policy) });
  }
  return named;
}

export async function addNamedStreamsToSnapshots<Read extends ReadStream>(
  tx: Pick<WorkTransaction, "eventsOf">,
  open: readonly Read[],
  policy: Policy,
): Promise<Read[]> {
  const byId = new Map(open.map((stream) => [stream.id, stream]));
  const snapshots: Read[] = [];
  for (const stream of open) {
    const names = streamsNamedUntilFirstStart(stream.history);
    snapshots.push({ ...stream, after: await readNamedStreams(tx, names, byId, policy) });
  }
  return snapshots;
}

export async function parkStreamsWhoseNamedOneEnded<Read extends ReadStream & { readonly origin: Origin }>(
  app: Pick<Application, "clock" | "ids" | "policy" | "troubles">,
  tx: WorkTransaction,
  open: readonly Read[],
): Promise<Read[]> {
  const left = new Map<StreamId, Read>();
  for (const stream of open) {
    const names = streamsNamedUntilFirstStart(stream.history);
    const after = await readNamedStreams(tx, names, left, app.policy, app.troubles);
    const wait = waitOf(after);
    if (wait.kind !== "ended") {
      left.set(stream.id, { ...stream, after });
      continue;
    }
    const { cameAfter, how } = wait;
    const ended = { type: "AfterEnded", cameAfter, how } as const;
    await handleCommand(app, tx, systemCommandMeta(app, stream.origin), stream.id, ended);
  }
  return [...left.values()];
}
