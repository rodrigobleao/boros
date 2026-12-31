import type { PendingEffect } from "../ports.ts";

type WithEffect = Pick<PendingEffect, "effect">;

export function isWaitForRemote({ effect }: WithEffect): boolean {
  return effect.kind === "AwaitChecks";
}

export function isRoundOfUnheldGates({ effect }: WithEffect): boolean {
  return effect.kind === "RunGates" && effect.purpose === "entry";
}

export function areSidesOfOneEntry(one: WithEffect, other: WithEffect): boolean {
  return (
    (isWaitForRemote(one) && isRoundOfUnheldGates(other)) ||
    (isRoundOfUnheldGates(one) && isWaitForRemote(other))
  );
}
