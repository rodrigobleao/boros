import { type EffectId, linesOfStreamsReadyToEnter, type StreamId, type StreamWithLog } from "@boros/kernel";
import type { PendingEffect } from "./ports.ts";

export type EffectsUnderWay = ReadonlyMap<StreamId, { readonly effect: EffectId }>;

export const NO_EFFECT_UNDER_WAY: EffectsUnderWay = new Map();

function isPartOfIntegration({ effect }: PendingEffect): boolean {
  switch (effect.kind) {
    case "Integrate":
      return true;
    case "RunGates":
    case "AwaitChecks":
      return effect.purpose === "integration";
    default:
      return false;
  }
}

export function streamsBehindFirstInLine(
  open: readonly StreamWithLog[],
  pending: readonly PendingEffect[],
  underWay: EffectsUnderWay,
): ReadonlySet<StreamId> {
  const integrationsUnderWay = pending
    .filter((each) => isPartOfIntegration(each) && underWay.get(each.stream)?.effect === each.id)
    .map(({ stream }) => stream);
  const lines = linesOfStreamsReadyToEnter(open, new Set(integrationsUnderWay));
  return new Set(lines.flatMap(({ behind }) => behind));
}

export function waitsForTurnInLine(
  pending: PendingEffect,
  behindFirstInLine: ReadonlySet<StreamId>,
): boolean {
  return behindFirstInLine.has(pending.stream) && isPartOfIntegration(pending);
}
