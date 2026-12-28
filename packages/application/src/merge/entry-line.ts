import { InstantSchema, linesOfStreamsReadyToEnter, type StreamId, type StreamWithLog } from "@boros/kernel";
import type { Application, PendingEffect, WorkTransaction } from "../ports.ts";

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

function linesWithIntegrationsBegunFirst(
  streamsAsCreated: readonly StreamWithLog[],
  pending: readonly PendingEffect[],
) {
  const begun = pending.filter(hasIntegrationBegun).map(({ stream }) => stream);
  return linesOfStreamsReadyToEnter(streamsAsCreated, new Set(begun));
}

export function streamsBehindFirstInLine(
  open: readonly StreamWithLog[],
  pending: readonly PendingEffect[],
): ReadonlySet<StreamId> {
  return new Set(linesWithIntegrationsBegunFirst(open, pending).flatMap(({ behind }) => behind));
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
  const pending = await app.store.transaction((tx) => tx.pendingEffects());
  return new Map(
    linesWithIntegrationsBegunFirst(streamsAsCreated, pending).flatMap(({ first, behind }) => {
      const inTurn = [first, ...behind];
      return inTurn.map((id, index) => [id, { position: index + 1, streamsInLine: inTurn.length }] as const);
    }),
  );
}
