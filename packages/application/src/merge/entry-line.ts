import {
  chooseNextOfEntryBatch,
  type EntryBatch,
  type EntryLine,
  InstantSchema,
  type KnownOfEntryBatch,
  linesOfStreamsReadyToEnter,
  type Policy,
  type StreamId,
  type StreamWithLog,
  type WhatStreamDoesInBatch,
} from "@boros/kernel";
import { type LogOfStream, readEachLogOnce, readUrgentStreams } from "../log/named-streams.ts";
import { isLetEndWhileHeld, isWorkGoingOn } from "../orders/pauses-of-project.ts";
import type { Application, PendingEffect, WorkTransaction } from "../ports.ts";
import { findStreamsAwayForTrunk } from "./check-on-trunk.ts";
import { isRoundOfUnheldGates } from "./sides-of-entry.ts";

export type PositionInEntryLine = {
  readonly position: number;
  readonly streamsInLine: number;
  readonly entersWith?: readonly StreamId[];
};

export type HeldByEntryLine = {
  readonly behind: ReadonlySet<StreamId>;
  readonly streamsTakingNoPlace: readonly StreamId[];
  readonly effects: ReadonlySet<PendingEffect>;
};

// why: the instant it began, kept in its place, would hold back the next boros after the clock was set back; held by "is asked for again at once by the next boros, though the clock was set back when the one before died"
const BEGUN_AND_DUE_AT_ONCE = InstantSchema.parse(0);

export type PolicyOfEntry = Pick<Policy, "streamsEnteringTogether">;

type ReaderOfEntryLines = Pick<WorkTransaction, "checksOnTrunkOf" | "knownOfEntryBatchIn">;

export type EntryLineByBatch = {
  readonly goingOn: EntryLine;
  readonly inTurn: readonly StreamId[];
  readonly does: WhatStreamDoesInBatch;
  readonly known: KnownOfEntryBatch;
};

export function isPartOfIntegration({ effect }: PendingEffect): boolean {
  switch (effect.kind) {
    case "Integrate":
      return true;
    case "AwaitChecks":
      return effect.purpose === "integration" || effect.roundOwed === true;
    case "RunGates":
      return effect.purpose === "integration" || effect.purpose === "entry";
    default:
      return false;
  }
}

export async function recordThatIntegrationBegan(
  tx: Pick<WorkTransaction, "postponeEffect">,
  pending: PendingEffect,
): Promise<void> {
  if (isPartOfIntegration(pending)) await tx.postponeEffect(pending.id, BEGUN_AND_DUE_AT_ONCE);
}

export async function listWorkOfIntegrations(
  tx: Pick<WorkTransaction, "pendingEffects">,
  streams: EntryBatch["standing"],
): Promise<PendingEffect[]> {
  const pending = await tx.pendingEffects();
  return streams.flatMap(({ stream }) =>
    pending.filter((each) => each.stream === stream && isPartOfIntegration(each)),
  );
}

export async function forgetThatIntegrationsBegan(
  tx: Pick<WorkTransaction, "pendingEffects" | "postponeEffect">,
  streams: EntryBatch["standing"],
): Promise<void> {
  for (const { id } of await listWorkOfIntegrations(tx, streams)) await tx.postponeEffect(id);
}

export async function endTurnOfStream(
  tx: Pick<WorkTransaction, "knownOfEntryBatchIn" | "postponeEffect">,
  { id, origin, stream }: PendingEffect,
): Promise<void> {
  const batch = (await tx.knownOfEntryBatchIn(origin))?.batch;
  const isEntering = batch?.stage === "entering" && batch.standing.some((each) => each.stream === stream);
  // why: the first of the batch may begin the entry of all before the turn in which the last passed is settled; held by "keeps the last as one that began, when the first began to enter before the turn of the last was settled"
  await tx.postponeEffect(id, isEntering ? BEGUN_AND_DUE_AT_ONCE : undefined);
}

export function hasIntegrationBegun(pending: PendingEffect): boolean {
  return isPartOfIntegration(pending) && pending.retryAt !== undefined;
}

async function readLineByBatch(
  tx: Pick<WorkTransaction, "knownOfEntryBatchIn">,
  line: EntryLine,
  { streamsEnteringTogether }: PolicyOfEntry,
): Promise<EntryLineByBatch> {
  const known = await tx.knownOfEntryBatchIn(line);
  const next = chooseNextOfEntryBatch(line, known, streamsEnteringTogether);
  const { alone, batch } = next.known;
  const inLine = [line.first, ...line.behind];
  const standing = batch.standing.map(({ stream }) => stream);
  const inTurn = [...new Set([...standing, ...alone, ...inLine])].filter((id) => inLine.includes(id));
  return { goingOn: next.line, inTurn, does: next.does, known: next.known };
}

export async function readEntryLines(
  tx: ReaderOfEntryLines,
  streamsAsCreated: readonly StreamWithLog[],
  pending: readonly PendingEffect[],
  urgent: ReadonlySet<StreamId>,
  policy: PolicyOfEntry,
): Promise<EntryLineByBatch[]> {
  const { waiting, returned } = await findStreamsAwayForTrunk(tx, pending);
  const inLine = streamsAsCreated.filter(({ id }) => !waiting.has(id));
  // why: a round of unheld gates that began before the wait would put the stream ahead of the one that entered the line meanwhile; held by "leave their stream behind the one that is entering when it comes back, and still hold its place"
  const isLeftFromBeforeWait = (each: PendingEffect) =>
    isRoundOfUnheldGates(each) && returned.has(each.stream);
  const begun = pending
    .filter((each) => hasIntegrationBegun(each) && !isLeftFromBeforeWait(each))
    .map(({ stream }) => stream);
  const lines: EntryLineByBatch[] = [];
  for (const line of linesOfStreamsReadyToEnter(inLine, new Set(begun), returned, urgent))
    lines.push(await readLineByBatch(tx, line, policy));
  return lines;
}

export function waitsForTurnInLine(
  pending: PendingEffect,
  behindFirstInLine: ReadonlySet<StreamId>,
): boolean {
  return behindFirstInLine.has(pending.stream) && isPartOfIntegration(pending);
}

function findWhatBatchesHold(
  lines: readonly EntryLineByBatch[],
  open: readonly StreamWithLog[],
  pending: readonly PendingEffect[],
  underWay: Pick<ReadonlySet<StreamId>, "has">,
): Pick<HeldByEntryLine, "effects" | "streamsTakingNoPlace"> {
  const left = new Set(
    lines.flatMap(({ known: { batch } }) => (batch.standing.length > 0 ? batch.left : [])),
  );
  const states = new Map(open.map(({ id, state }) => [id, state]));
  return {
    streamsTakingNoPlace: open
      .filter((stream) => left.has(stream.id) && !isWorkGoingOn(stream, underWay))
      .map(({ id }) => id),
    effects: new Set(
      pending.filter((each) => left.has(each.stream) && !isLetEndWhileHeld(each, states.get(each.stream))),
    ),
  };
}

export async function readWhatEntryLineHolds(
  tx: ReaderOfEntryLines,
  open: readonly StreamWithLog[],
  pending: readonly PendingEffect[],
  underWay: Pick<ReadonlySet<StreamId>, "has">,
  urgent: ReadonlySet<StreamId>,
  policy: PolicyOfEntry,
): Promise<HeldByEntryLine> {
  const lines = await readEntryLines(tx, open, pending, urgent, policy);
  const behind = new Set(lines.flatMap(({ goingOn }) => goingOn.behind));
  const heldByBatches = findWhatBatchesHold(lines, open, pending, underWay);
  const { waiting: away } = await findStreamsAwayForTrunk(tx, pending);
  const lastRounds = pending.filter(isRoundOfUnheldGates);
  const heldForTrunk = lastRounds.filter(({ stream }) => away.has(stream));
  const goingOn = new Set(lastRounds.map(({ stream }) => stream).filter((stream) => underWay.has(stream)));
  return {
    behind,
    streamsTakingNoPlace: [
      ...[...behind, ...heldForTrunk.map(({ stream }) => stream)].filter((stream) => !goingOn.has(stream)),
      ...heldByBatches.streamsTakingNoPlace,
    ],
    effects: new Set([...heldForTrunk, ...heldByBatches.effects]),
  };
}

function nameStreamsEnteringWith(
  { standing }: EntryBatch,
  stream: StreamId,
): Pick<PositionInEntryLine, "entersWith"> {
  const others = standing.map((each) => each.stream).filter((each) => each !== stream);
  const isStanding = others.length < standing.length;
  return isStanding && others.length > 0 ? { entersWith: others } : {};
}

export async function positionsInEntryLine(
  app: Pick<Application, "policy" | "store">,
  streamsAsCreated: readonly LogOfStream[],
): Promise<ReadonlyMap<StreamId, PositionInEntryLine>> {
  const lines = await app.store.transaction(async (tx) => {
    const urgent = await readUrgentStreams(tx, streamsAsCreated, readEachLogOnce(tx));
    return readEntryLines(tx, streamsAsCreated, await tx.pendingEffects(), urgent, app.policy);
  });
  return new Map(
    lines.flatMap(({ inTurn, known: { batch } }) =>
      inTurn.map((id, index) => {
        const place = { position: index + 1, streamsInLine: inTurn.length };
        return [id, { ...place, ...nameStreamsEnteringWith(batch, id) }] as const;
      }),
    ),
  );
}
