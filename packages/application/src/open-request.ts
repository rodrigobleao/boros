import {
  type After,
  CommandIdSchema,
  type CommandMeta,
  canWaitOnNamedStreams,
  findFirstRefusedNameInAfter,
  findNameInAfterReachingReplaced,
  isCancelledOrToldToStop,
  type StreamCommand,
  type StreamId,
  type StreamState,
} from "@boros/kernel";
import { streamsNamedUntilFirstStart } from "./after.ts";
import { type CommandResult, handleCommand } from "./handle-command.ts";
import { logOf } from "./log.ts";
import type { Application, WorkTransaction } from "./ports.ts";

type RequestToOpen = {
  readonly stream: StreamId;
  readonly command: StreamCommand;
  readonly after: After | undefined;
  readonly replaces: StreamId | undefined;
};

type RefusedRequest =
  | { readonly kind: "after_refused"; readonly name: StreamId }
  | { readonly kind: "replaced_not_found"; readonly name: StreamId }
  | { readonly kind: "replaced_not_cancelled"; readonly name: StreamId }
  | { readonly kind: "cycle_refused"; readonly name: StreamId; readonly replaced: StreamId };

export type RequestResult = CommandResult | RefusedRequest;

type StreamWithNames = {
  readonly id: StreamId;
  readonly state: StreamState;
  readonly names: readonly StreamId[];
};

async function readStreamsWithNames(
  tx: Pick<WorkTransaction, "eventsOf">,
  streams: readonly StreamId[],
): Promise<StreamWithNames[]> {
  const read: StreamWithNames[] = [];
  for (const id of streams) {
    const { history, state } = await logOf(tx, id);
    read.push({ id, state, names: streamsNamedUntilFirstStart(history) });
  }
  return read;
}

function findRefusalOfReplacement(
  streams: readonly StreamWithNames[],
  replaced: StreamId,
  after: After,
): RefusedRequest | undefined {
  const found = streams.find(({ id }) => id === replaced);
  if (found === undefined) return { kind: "replaced_not_found", name: replaced };
  if (!isCancelledOrToldToStop(found.state)) return { kind: "replaced_not_cancelled", name: replaced };
  const namesOfNotStarted = new Map(streams.map(({ id, names }) => [id, names]));
  const name = findNameInAfterReachingReplaced(after, replaced, namesOfNotStarted);
  return name === undefined ? undefined : { kind: "cycle_refused", name, replaced };
}

export async function openStreamOfRequest(
  app: Pick<Application, "clock" | "ids" | "policy">,
  tx: WorkTransaction,
  envelope: CommandMeta,
  { stream, command, after, replaces }: RequestToOpen,
): Promise<RequestResult> {
  const origin = { organization: envelope.organization, project: envelope.project };
  if (after !== undefined) {
    const name = findFirstRefusedNameInAfter(after, stream, new Set(await tx.streamsOf(origin)));
    if (name !== undefined) return { kind: "after_refused", name };
  }
  if (replaces === undefined) return handleCommand(app, tx, envelope, stream, command);

  if (await tx.hasCommand(envelope.id)) return { kind: "duplicate" };
  const streams = await readStreamsWithNames(tx, await tx.streamsOf(origin));
  const refusal = findRefusalOfReplacement(streams, replaces, after ?? []);
  if (refusal !== undefined) return refusal;
  const result = await handleCommand(app, tx, envelope, stream, command);
  if (result.kind !== "accepted") return result;
  const replaceName = { type: "ReplaceAfter", replaced: replaces, replacement: stream } as const;
  for (const { id, state, names } of streams) {
    if (!canWaitOnNamedStreams(state) || !names.includes(replaces)) continue;
    const envelopeOfReplacement = { ...envelope, id: CommandIdSchema.parse(app.ids.next()) };
    await handleCommand(app, tx, envelopeOfReplacement, id, replaceName);
  }
  return result;
}
