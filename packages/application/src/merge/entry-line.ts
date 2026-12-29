import {
  type EntryLine,
  InstantSchema,
  linesOfStreamsReadyToEnter,
  type StreamId,
  type StreamWithLog,
} from "@boros/kernel";
import type { Application, PendingEffect, WorkTransaction } from "../ports.ts";
import { findStreamsAwayForTrunk } from "./check-on-trunk.ts";

export type PositionInEntryLine = { readonly position: number; readonly streamsInLine: number };

// why: the instant it began, kept in its place, would hold back the next boros after the clock was set back; held by "is asked for again at once by the next boros, though the clock was set back when the one before died"
const BEGUN_AND_DUE_AT_ONCE = InstantSchema.parse(0);

function isPartOfIntegration({ effect }: PendingEffect): boolean {
  switch (effect.kind) {
    case "Integrate":
      return true;
    case "RunGates":
    case "AwaitChecks":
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
): Promise<EntryLine[]> {
  const { waiting, returned } = await findStreamsAwayForTrunk(tx, pending);
  const inLine = streamsAsCreated.filter(({ id }) => !waiting.has(id));
  const begun = pending.filter(hasIntegrationBegun).map(({ stream }) => stream);
  return linesOfStreamsReadyToEnter(inLine, new Set(begun), returned);
}

export async function streamsBehindFirstInLine(
  tx: Pick<WorkTransaction, "checksOnTrunkOf">,
  open: readonly StreamWithLog[],
  pending: readonly PendingEffect[],
): Promise<ReadonlySet<StreamId>> {
  const lines = await readEntryLines(tx, open, pending);
  return new Set(lines.flatMap(({ behind }) => behind));
}

export function waitsForTurnInLine(
  pending: PendingEffect,
  behindFirstInLine: ReadonlySet<StreamId>,
): boolean {
  return behindFirstInLine.has(pending.stream) && isPartOfIntegration(pending);
}

export async function positionsInEntryLine(
  app: Pick<Application, "store">,
  streamsAsCreated: readonly StreamWithLog[],
): Promise<ReadonlyMap<StreamId, PositionInEntryLine>> {
  const lines = await app.store.transaction(async (tx) =>
    readEntryLines(tx, streamsAsCreated, await tx.pendingEffects()),
  );
  return new Map(
    lines.flatMap(({ first, behind }) => {
      const inTurn = [first, ...behind];
      return inTurn.map((id, index) => [id, { position: index + 1, streamsInLine: inTurn.length }] as const);
    }),
  );
}
