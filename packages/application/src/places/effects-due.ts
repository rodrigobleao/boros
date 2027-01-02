import type { Effect, Instant, StreamId } from "@boros/kernel";
import { isWaitForRemote } from "../merge/sides-of-entry.ts";
import type { PendingEffect } from "../ports.ts";

type EffectThatMayWait = Pick<Effect, "kind"> & { readonly notBefore?: Instant | undefined };

export function isEffectDue({ effect, retryAt }: PendingEffect, now: Instant): boolean {
  const { notBefore }: EffectThatMayWait = effect;
  return (notBefore === undefined || notBefore <= now) && (retryAt === undefined || retryAt <= now);
}

export function listInstantsOfNextTries(pending: readonly PendingEffect[], now: Instant): Instant[] {
  const retries = pending.map((each) => each.retryAt);
  return retries.filter((instant): instant is Instant => instant !== undefined && instant > now);
}

export function findStreamsWaitingForNextTry(
  pending: readonly PendingEffect[],
  now: Instant,
): ReadonlySet<StreamId> {
  const workHere = pending.filter((each) => !isWaitForRemote(each));
  const due = new Set(workHere.filter((each) => isEffectDue(each, now)).map(({ stream }) => stream));
  return new Set(workHere.map(({ stream }) => stream).filter((stream) => !due.has(stream)));
}
