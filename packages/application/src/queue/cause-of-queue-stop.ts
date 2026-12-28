import {
  type CommandId,
  CommandIdSchema,
  eventsSinceProgress,
  isCouldNotRun,
  isFailureOfSharedCause,
  kindsOfKeysInText,
  type StreamId,
} from "@boros/kernel";
import { cutToFirstLinesOfGate } from "../gates/gate-runner.ts";
import type { IdSource, StoredEvent } from "../ports.ts";
import type { QueueStop } from "./queue-stop.ts";

const LINE_END = /\r?\n/;

function replaceLineThatHoldsKey(line: string): string {
  const kinds = kindsOfKeysInText(line);
  return kinds.length === 0 ? line : kinds.map((kind) => `[a key: ${kind}]`).join(" ");
}

export function replaceLinesThatHoldKeys(text: string): string {
  return text.split(LINE_END).map(replaceLineThatHoldsKey).join("\n");
}

export function tellFailureAsStopKeepsIt(event: StoredEvent): StoredEvent {
  const { meta, body } = event;
  return isCouldNotRun(body)
    ? { meta, body: { ...body, detail: cutToFirstLinesOfGate(replaceLinesThatHoldKeys(body.detail)) } }
    : event;
}

export function isFailureOfStop(failure: StoredEvent, stop: QueueStop): boolean {
  // why: a stop holds its first lines cut and with no key, so the lines of a failure as it was reported may never be the same; held by "keeps no line that holds a key, and still takes up the streams that printed it"
  return isFailureOfSharedCause(tellFailureAsStopKeepsIt(failure), stop);
}

export function nameTakingUp(ids: Pick<IdSource, "of">, { id }: QueueStop, stream: StreamId): CommandId {
  return CommandIdSchema.parse(ids.of(JSON.stringify(["taken up by a passing rehearsal", id, stream])));
}

export function hasFailedAgainSinceTakenUp(
  ids: Pick<IdSource, "of">,
  history: readonly StoredEvent[],
  failure: StoredEvent,
  stopsOfProject: readonly QueueStop[],
): boolean {
  const { id, stream } = failure.meta;
  const takingsUp = stopsOfProject
    .filter((stop) => isFailureOfStop(failure, stop))
    .map((stop) => nameTakingUp(ids, stop, stream));
  const beforeFailure = history.slice(
    0,
    history.findIndex(({ meta }) => meta.id === id),
  );
  return eventsSinceProgress(beforeFailure).some(({ meta }) => takingsUp.includes(meta.causedBy));
}
