import {
  type After,
  CommandIdSchema,
  type CommandMeta,
  canWaitOnNamedStreams,
  findFirstRefusedNameInAfter,
  findLastPartOfDivided,
  findNameInAfterReachingReplaced,
  isCancelledOrToldToStop,
  type StreamCommand,
  type StreamId,
  type StreamState,
} from "@boros/kernel";
import { type CommandResult, handleCommand } from "../log/handle-command.ts";
import { logOf } from "../log/log.ts";
import { streamsNamedUntilFirstStart } from "../log/named-streams.ts";
import type { Application, WorkTransaction } from "../ports.ts";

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
  readonly lastPart: StreamId | undefined;
  readonly names: readonly StreamId[];
};

async function readStreamsWithNames(
  tx: Pick<WorkTransaction, "eventsOf">,
  streams: readonly StreamId[],
): Promise<StreamWithNames[]> {
  const read: StreamWithNames[] = [];
  for (const id of streams) {
    const { history, state } = await logOf(tx, id);
    const lastPart = findLastPartOfDivided(state);
    const names = lastPart === undefined ? streamsNamedUntilFirstStart(history) : [lastPart];
    read.push({ id, state, lastPart, names });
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

async function moveWaitingStreamsToReplacement(
  app: Pick<Application, "clock" | "ids" | "policy">,
  tx: WorkTransaction,
  envelope: CommandMeta,
  streams: readonly StreamWithNames[],
  { replaces, replacement }: { readonly replaces: StreamId; readonly replacement: StreamId },
): Promise<void> {
  const readAsReplaced = new Set(
    streams.filter(({ id, lastPart }) => id === replaces || lastPart === replaces).map(({ id }) => id),
  );
  for (const { id, names } of streams.filter(({ state }) => canWaitOnNamedStreams(state))) {
    for (const replaced of names.filter((name) => readAsReplaced.has(name))) {
      const envelopeOfReplacement = { ...envelope, id: CommandIdSchema.parse(app.ids.next()) };
      await handleCommand(app, tx, envelopeOfReplacement, id, {
        type: "ReplaceAfter",
        replaced,
        replacement,
      });
    }
  }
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
  await moveWaitingStreamsToReplacement(app, tx, envelope, streams, { replaces, replacement: stream });
  return result;
}
