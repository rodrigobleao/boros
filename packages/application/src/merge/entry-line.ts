import {
  type EntryLine,
  InstantSchema,
  linesOfStreamsReadyToEnter,
  type StreamId,
  type StreamWithLog,
} from "@boros/kernel";
import { type LogOfStream, readEachLogOnce, readUrgentStreams } from "../log/named-streams.ts";
import type { Application, PendingEffect, WorkTransaction } from "../ports.ts";
import { findStreamsAwayForTrunk } from "./check-on-trunk.ts";
import { isRoundOfUnheldGates } from "./sides-of-entry.ts";

export type PositionInEntryLine = { readonly position: number; readonly streamsInLine: number };

export type HeldByEntryLine = {
  readonly behind: ReadonlySet<StreamId>;
  readonly streamsTakingNoPlace: readonly StreamId[];
  readonly effects: ReadonlySet<PendingEffect>;
};

// why: the instant it began, kept in its place, would hold back the next boros after the clock was set back; held by "is asked for again at once by the next boros, though the clock was set back when the one before died"
const BEGUN_AND_DUE_AT_ONCE = InstantSchema.parse(0);

function isPartOfIntegration({ effect }: PendingEffect): boolean {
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

export function hasIntegrationBegun(pending: PendingEffect): boolean {
  return isPartOfIntegration(pending) && pending.retryAt !== undefined;
}

async function readEntryLines(
  tx: Pick<WorkTransaction, "checksOnTrunkOf">,
  streamsAsCreated: readonly StreamWithLog[],
  pending: readonly PendingEffect[],
  urgent: ReadonlySet<StreamId>,
): Promise<EntryLine[]> {
  const { waiting, returned } = await findStreamsAwayForTrunk(tx, pending);
  const inLine = streamsAsCreated.filter(({ id }) => !waiting.has(id));
  // why: a round of unheld gates that began before the wait would put the stream ahead of the one that entered the line meanwhile; held by "leave their stream behind the one that is entering when it comes back, and still hold its place"
  const isLeftFromBeforeWait = (each: PendingEffect) =>
    isRoundOfUnheldGates(each) && returned.has(each.stream);
  const begun = pending
    .filter((each) => hasIntegrationBegun(each) && !isLeftFromBeforeWait(each))
    .map(({ stream }) => stream);
  return linesOfStreamsReadyToEnter(inLine, new Set(begun), returned, urgent);
}

export async function streamsBehindFirstInLine(
  tx: Pick<WorkTransaction, "checksOnTrunkOf">,
  open: readonly StreamWithLog[],
  pending: readonly PendingEffect[],
  urgent: ReadonlySet<StreamId>,
): Promise<ReadonlySet<StreamId>> {
  const lines = await readEntryLines(tx, open, pending, urgent);
  return new Set(lines.flatMap(({ behind }) => behind));
}

export function waitsForTurnInLine(
  pending: PendingEffect,
  behindFirstInLine: ReadonlySet<StreamId>,
): boolean {
  return behindFirstInLine.has(pending.stream) && isPartOfIntegration(pending);
}

export async function readWhatEntryLineHolds(
  tx: Pick<WorkTransaction, "checksOnTrunkOf">,
  open: readonly StreamWithLog[],
  pending: readonly PendingEffect[],
  underWay: Pick<ReadonlySet<StreamId>, "has">,
  urgent: ReadonlySet<StreamId>,
): Promise<HeldByEntryLine> {
  const behind = await streamsBehindFirstInLine(tx, open, pending, urgent);
  const { waiting: away } = await findStreamsAwayForTrunk(tx, pending);
  const lastRounds = pending.filter(isRoundOfUnheldGates);
  const heldForTrunk = lastRounds.filter(({ stream }) => away.has(stream));
  const goingOn = new Set(lastRounds.map(({ stream }) => stream).filter((stream) => underWay.has(stream)));
  return {
    behind,
    streamsTakingNoPlace: [...behind, ...heldForTrunk.map(({ stream }) => stream)].filter(
      (stream) => !goingOn.has(stream),
    ),
    effects: new Set(heldForTrunk),
  };
}

export async function positionsInEntryLine(
  app: Pick<Application, "store">,
  streamsAsCreated: readonly LogOfStream[],
): Promise<ReadonlyMap<StreamId, PositionInEntryLine>> {
  const lines = await app.store.transaction(async (tx) => {
    const urgent = await readUrgentStreams(tx, streamsAsCreated, readEachLogOnce(tx));
    return readEntryLines(tx, streamsAsCreated, await tx.pendingEffects(), urgent);
  });
  return new Map(
    lines.flatMap(({ first, behind }) => {
      const inTurn = [first, ...behind];
      return inTurn.map((id, index) => [id, { position: index + 1, streamsInLine: inTurn.length }] as const);
    }),
  );
}
