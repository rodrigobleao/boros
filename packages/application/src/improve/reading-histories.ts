import type { Actor, Instant, StreamId } from "@boros/kernel";
import { clipTo } from "../agent/ask-runtime.ts";
import type { StoredEvent } from "../ports.ts";
import { writeInstantAsDate } from "../queue/own-work-for-stop.ts";
import { describeRounds, listLatestOfKind } from "../recovery/analyst-brief.ts";
import { listRoundsOfWork } from "../recovery/rounds.ts";
import type { Signal } from "../reports/signal.ts";
import { countWithNoun, keepFirstTextsThatFit, oneLine } from "../shared/text.ts";

export const MAX_ROUNDS_OF_STREAM_CHARS = 12_000;
export const MAX_ROUND_OF_STREAM_CHARS = 4_000;
export const MAX_HISTORIES_CHARS = 150_000;
export const MAX_WORDS_OF_STOP_CHARS = 400;

const ROOM_OF_ROUNDS = {
  mostChars: MAX_ROUNDS_OF_STREAM_CHARS,
  mostCharsOfRound: MAX_ROUND_OF_STREAM_CHARS,
};
const BETWEEN_HISTORIES = "\n\n";

type History = readonly StoredEvent[];

export type HistoryTold = { readonly stream: StreamId; readonly text: string };
export type HistoriesTold = { readonly told: readonly HistoryTold[]; readonly leftOut: number };

function nameWhoGaveIt(actor: Actor): string {
  return actor.kind === "system" ? "boros" : `the ${actor.kind} ${actor.id}`;
}

function describeStopOrStart(body: StoredEvent["body"]): string | undefined {
  switch (body.type) {
    case "StreamParked":
      return `parked as ${body.reason}: ${clipTo(oneLine(body.detail), MAX_WORDS_OF_STOP_CHARS)}`;
    case "StreamStopping":
      return `told to stop: ${clipTo(oneLine(body.why), MAX_WORDS_OF_STOP_CHARS)}`;
    case "StreamResumed":
      return body.newVersion === undefined
        ? "taken up again"
        : `taken up again, since a new version of boros changed what had stopped it: ${body.newVersion.part.name}`;
    case "StreamAuthorized":
      return "let into the trunk";
    default:
      return undefined;
  }
}

function listStopsAndStarts(history: History, since: Instant): string[] {
  return history
    .filter(({ meta }) => meta.occurredAt >= since)
    .flatMap(({ body, meta }) => {
      const told = describeStopOrStart(body);
      const when = writeInstantAsDate(meta.occurredAt);
      return told === undefined ? [] : [`${when}, by ${nameWhoGaveIt(meta.actor)}: ${told}`];
    });
}

function tellHistoryOfStream(stream: StreamId, history: History, since: Instant): HistoryTold {
  const stopsAndStarts = listLatestOfKind(
    `Its stops and starts since ${writeInstantAsDate(since)}`,
    listStopsAndStarts(history, since),
  );
  const rounds = listRoundsOfWork(history, { pathsOfLastSeals: "not_read", standing: new Set() });
  const parts = [`The stream ${stream}.`, stopsAndStarts, describeRounds(rounds, ROOM_OF_ROUNDS)];
  return { stream, text: parts.join("\n\n") };
}

export function tellHistoriesOfSignals(
  histories: readonly History[],
  signals: readonly Signal[],
  since: Instant,
): HistoriesTold {
  const named = [...new Set(signals.flatMap(({ streams }) => streams.named))];
  const all = named.map((stream) =>
    tellHistoryOfStream(
      stream,
      histories.flatMap((history) => history.filter(({ meta }) => meta.stream === stream)),
      since,
    ),
  );
  const texts = all.map(({ text }) => text);
  const fitting = keepFirstTextsThatFit(texts, BETWEEN_HISTORIES, MAX_HISTORIES_CHARS).length;
  return { told: all.slice(0, fitting), leftOut: all.length - fitting };
}

export function describeHistories({ told, leftOut }: HistoriesTold): string {
  const others = `The history of ${countWithNoun(leftOut, "more stream")} is left out, for these to fit.`;
  return [
    "The history of each stream that the signals name, in their order.",
    ...told.map(({ text }) => text),
    ...(leftOut === 0 ? [] : [others]),
  ].join(BETWEEN_HISTORIES);
}
