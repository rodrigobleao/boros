import { z } from "zod";
import { type CommitId, CommitIdSchema } from "../plan/plan.ts";
import { type StreamId, StreamIdSchema } from "../shared/ids.ts";
import type { EntryLine } from "./entry-line.ts";

const FEWEST_STREAMS_IN_BATCH = 1;

const StandingStreamSchema = z.object({ stream: StreamIdSchema, head: CommitIdSchema }).readonly();
type StandingStream = z.infer<typeof StandingStreamSchema>;

const StreamsOutsideBatchSchema = z.object({
  left: z.array(StreamIdSchema).readonly(),
  putOnAnother: z.array(StreamIdSchema).readonly(),
});

export const EntryBatchSchema = z.discriminatedUnion("stage", [
  StreamsOutsideBatchSchema.extend({
    stage: z.literal("gathering"),
    standing: z.array(StandingStreamSchema).readonly(),
  }).readonly(),
  StreamsOutsideBatchSchema.extend({
    stage: z.enum(["closed", "passed", "entering"]),
    standing: z.tuple([StandingStreamSchema]).rest(StandingStreamSchema).readonly(),
  }).readonly(),
]);
export type EntryBatch = z.infer<typeof EntryBatchSchema>;

export const KnownOfEntryBatchSchema = z
  .object({
    nextMayHave: z.number().int().min(FEWEST_STREAMS_IN_BATCH).optional(),
    alone: z.array(StreamIdSchema).readonly(),
    batch: EntryBatchSchema,
  })
  .readonly();
export type KnownOfEntryBatch = z.infer<typeof KnownOfEntryBatchSchema>;

export type WhatStreamDoesInBatch =
  | { readonly kind: "put_on_trunk" }
  | { readonly kind: "put_on_last"; readonly on: CommitId }
  | { readonly kind: "judged_as_last"; readonly head: CommitId }
  | { readonly kind: "enter"; readonly trunkGoesTo: CommitId };

export type NextOfEntryBatch = {
  readonly line: EntryLine;
  readonly does: WhatStreamDoesInBatch;
  readonly known: KnownOfEntryBatch;
};

export type HappenedToEntryBatch =
  | { readonly kind: "put_on_trunk"; readonly stream: StreamId; readonly head: CommitId }
  | {
      readonly kind: "put_on_last";
      readonly stream: StreamId;
      readonly head: CommitId;
      readonly on: CommitId;
    }
  | { readonly kind: "left"; readonly stream: StreamId }
  | { readonly kind: "passed"; readonly head: CommitId }
  | { readonly kind: "refused"; readonly head: CommitId }
  | { readonly kind: "began_to_enter"; readonly head: CommitId }
  | { readonly kind: "trunk_moved_from_outside" };

type StreamsInTurn = readonly [StreamId, ...StreamId[]];

const NOTHING_KNOWN: KnownOfEntryBatch = {
  alone: [],
  batch: { stage: "gathering", standing: [], left: [], putOnAnother: [] },
};

function leaveStreamsOut(streams: readonly StreamId[], leftOut: readonly StreamId[]): readonly StreamId[] {
  return streams.filter((stream) => !leftOut.includes(stream));
}

function streamsThatStand({ standing }: EntryBatch): readonly StreamId[] {
  return standing.map(({ stream }) => stream);
}

function gatherBatchAgainFromFirst({ putOnAnother }: Pick<EntryBatch, "putOnAnother">): EntryBatch {
  return { stage: "gathering", standing: [], left: [], putOnAnother };
}

function isEntryBatchUndone(batch: EntryBatch, inLine: StreamsInTurn, number: number): boolean {
  const standing = streamsThatStand(batch);
  const [front] = standing.filter((stream) => inLine.includes(stream));
  if (number === 1 && front !== undefined && front !== inLine[0]) return true;
  if (batch.stage === "entering") return false;
  return standing.length > number || !standing.every((stream) => inLine.includes(stream));
}

function keepWhatLineStillHolds(
  { nextMayHave, alone, batch }: KnownOfEntryBatch,
  inLine: StreamsInTurn,
  number: number,
): KnownOfEntryBatch {
  return {
    nextMayHave,
    alone: number === 1 ? [] : alone.filter((stream) => inLine.includes(stream)),
    batch: isEntryBatchUndone(batch, inLine, number) ? gatherBatchAgainFromFirst(batch) : batch,
  };
}

function putRefusedStreamsFirst(inLine: StreamsInTurn, alone: readonly StreamId[]): StreamsInTurn {
  const [first, ...others] = alone;
  return first === undefined ? inLine : [first, ...others, ...leaveStreamsOut(inLine, alone)];
}

function countStreamsBatchMayHave({ nextMayHave, alone }: KnownOfEntryBatch, number: number): number {
  return alone.length > 0 ? 1 : Math.min(nextMayHave ?? number, number);
}

function keepKnownAfterEntry(known: KnownOfEntryBatch, number: number): KnownOfEntryBatch {
  const { nextMayHave, alone, batch } = known;
  const entered = streamsThatStand(batch);
  return {
    nextMayHave:
      nextMayHave === undefined ? undefined : Math.min(number, Math.max(nextMayHave, entered.length + 1)),
    alone,
    batch: gatherBatchAgainFromFirst({ putOnAnother: leaveStreamsOut(batch.putOnAnother, entered) }),
  };
}

type TurnInBatch = {
  readonly stream: StreamId;
  readonly does: WhatStreamDoesInBatch;
  readonly known: KnownOfEntryBatch;
};

function putFirstOnTrunk(known: KnownOfEntryBatch, inLine: StreamsInTurn): TurnInBatch {
  const [stream] = putRefusedStreamsFirst(inLine, known.alone);
  return { stream, does: { kind: "put_on_trunk" }, known };
}

function findTurnWhileGathering(
  known: KnownOfEntryBatch,
  inLine: StreamsInTurn,
  number: number,
): TurnInBatch {
  const { batch } = known;
  const { left, putOnAnother } = batch;
  const [first, ...others] = batch.standing;
  if (first === undefined) return putFirstOnTrunk(known, inLine);
  const last = others.at(-1) ?? first;
  const [next] = leaveStreamsOut(putRefusedStreamsFirst(inLine, known.alone), streamsThatStand(batch));
  const isFull = batch.standing.length >= countStreamsBatchMayHave(known, number);
  if (!isFull && next !== undefined && !left.includes(next)) {
    return { stream: next, does: { kind: "put_on_last", on: last.head }, known };
  }
  return {
    stream: last.stream,
    does: { kind: "judged_as_last", head: last.head },
    known: { ...known, batch: { stage: "closed", standing: [first, ...others], left, putOnAnother } },
  };
}

function findTurnInBatch(known: KnownOfEntryBatch, inLine: StreamsInTurn, number: number): TurnInBatch {
  const { batch } = known;
  if (batch.stage === "gathering") return findTurnWhileGathering(known, inLine, number);
  const [first, ...others] = batch.standing;
  const last = others.at(-1) ?? first;
  if (batch.stage === "closed") {
    return { stream: last.stream, does: { kind: "judged_as_last", head: last.head }, known };
  }
  const next = streamsThatStand(batch).find((stream) => inLine.includes(stream));
  if (next !== undefined) return { stream: next, does: { kind: "enter", trunkGoesTo: last.head }, known };
  return putFirstOnTrunk(keepKnownAfterEntry(known, number), inLine);
}

export function chooseNextOfEntryBatch(
  line: EntryLine,
  known: KnownOfEntryBatch | undefined,
  number: number,
): NextOfEntryBatch {
  const inLine: StreamsInTurn = [line.first, ...line.behind];
  const held = keepWhatLineStillHolds(known ?? NOTHING_KNOWN, inLine, number);
  const turn = findTurnInBatch(held, inLine, number);
  const behind = leaveStreamsOut(putRefusedStreamsFirst(inLine, turn.known.alone), [turn.stream]);
  return { line: { ...line, first: turn.stream, behind }, does: turn.does, known: turn.known };
}

function keepBatchAfterLeaving(batch: EntryBatch, stream: StreamId): EntryBatch {
  if (!streamsThatStand(batch).includes(stream)) {
    return { ...batch, left: [...leaveStreamsOut(batch.left, [stream]), stream] };
  }
  return batch.stage === "entering" ? batch : gatherBatchAgainFromFirst(batch);
}

function keepBatchWithOneMore(batch: EntryBatch, { stream, head }: StandingStream, on: CommitId): EntryBatch {
  const putOnAnother = [...leaveStreamsOut(batch.putOnAnother, [stream]), stream];
  if (batch.stage !== "gathering" || batch.standing.at(-1)?.head !== on) return { ...batch, putOnAnother };
  return {
    ...batch,
    standing: [...batch.standing, { stream, head }],
    putOnAnother,
  };
}

export function keepEntryBatchAfter(
  knownBefore: KnownOfEntryBatch | undefined,
  happened: HappenedToEntryBatch,
): KnownOfEntryBatch {
  const known = knownBefore ?? NOTHING_KNOWN;
  const { alone, batch } = known;
  const headOfLast = batch.standing.at(-1)?.head;
  switch (happened.kind) {
    case "put_on_trunk": {
      const { stream, head } = happened;
      const left = leaveStreamsOut(batch.left, [stream]);
      const putOnAnother = leaveStreamsOut(batch.putOnAnother, [stream]);
      return {
        ...known,
        batch: { stage: "gathering", standing: [{ stream, head }], left, putOnAnother },
      };
    }
    case "put_on_last":
      return { ...known, batch: keepBatchWithOneMore(batch, happened, happened.on) };
    case "left":
      return {
        ...known,
        alone: leaveStreamsOut(alone, [happened.stream]),
        batch: keepBatchAfterLeaving(batch, happened.stream),
      };
    case "passed":
      if (batch.stage !== "closed" || headOfLast !== happened.head) return known;
      return { ...known, batch: { ...batch, stage: "passed" } };
    case "began_to_enter":
      if (batch.stage !== "passed" || headOfLast !== happened.head) return known;
      return { ...known, batch: { ...batch, stage: "entering" } };
    case "refused": {
      if (batch.stage !== "closed" || headOfLast !== happened.head) return known;
      const refused = streamsThatStand(batch);
      return {
        nextMayHave: 1,
        alone: [...refused, ...leaveStreamsOut(alone, refused)],
        batch: gatherBatchAgainFromFirst(batch),
      };
    }
    case "trunk_moved_from_outside":
      return { ...known, batch: gatherBatchAgainFromFirst(batch) };
  }
}
