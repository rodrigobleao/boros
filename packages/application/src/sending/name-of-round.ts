import { type EffectId, EffectIdSchema } from "@boros/kernel";
import type { CheckOnTrunk } from "../merge/check-on-trunk.ts";
import type { Application, PendingEffect } from "../ports.ts";

export function nameRoundSentAnew(
  { ids }: Pick<Application, "ids">,
  { id }: PendingEffect,
  timesSentAnew: number,
): EffectId | undefined {
  if (timesSentAnew === 0) return undefined;
  return EffectIdSchema.parse(ids.of(JSON.stringify([id, timesSentAnew])));
}

export function nameRoundInLine(
  app: Pick<Application, "ids">,
  pending: PendingEffect,
  checks: readonly CheckOnTrunk[],
): EffectId {
  const returns = checks.flatMap(({ returned }) => returned).filter((id) => id === pending.id);
  return nameRoundSentAnew(app, pending, returns.length) ?? pending.id;
}
