import {
  type Answer,
  type Effect,
  findChecksAwaitedBy,
  nextForgeReadAt,
  type StreamState,
} from "@boros/kernel";
import { ForgeGaveNoAnswer } from "../gates/remote-checks.ts";
import { type NextOfWaitForTrunk, settleWaitForTrunk } from "../gates/wait-for-trunk.ts";
import { logOf } from "../log/log.ts";
import { saidBy } from "../log/troubles.ts";
import type { Application, PendingEffect, WorkTransaction } from "../ports.ts";
import { keepBeginningOfFailure } from "../shared/lines-that-hold-keys.ts";

export type Attempt =
  | { readonly kind: "done"; readonly answer: Answer | undefined }
  | { readonly kind: "failed"; readonly why: string };

type SilenceOfForge = { readonly kind: "forge_silent"; readonly why: string };

export type AttemptOrWait =
  Attempt | SilenceOfForge | { readonly kind: "waits"; readonly next: NextOfWaitForTrunk };

export function tellSilenceFromFailure(error: unknown): AttemptOrWait {
  return { kind: error instanceof ForgeGaveNoAnswer ? "forge_silent" : "failed", why: saidBy(error) };
}

function findReadingOfTrunkAwaited(state: StreamState): number | undefined {
  if (state.status !== "merged") return undefined;
  const { trunk }: { readonly trunk: { readonly kind: string; readonly reading?: number } } = state;
  return trunk.reading;
}

function isAnswerOfForgeAwaited(state: StreamState, effect: Effect): boolean {
  switch (effect.kind) {
    case "AwaitChecks":
      return findChecksAwaitedBy(state)?.ask === effect.ask;
    case "ReadTrunk":
      return findReadingOfTrunkAwaited(state) === effect.reading;
    default:
      return false;
  }
}

async function postponeUntilNextForgeRead(
  { clock, policy }: Pick<Application, "clock" | "policy">,
  tx: WorkTransaction,
  { id }: PendingEffect,
  why: string,
): Promise<void> {
  const now = clock.now();
  // why: the forge may have answered since the pass read this effect, which ended the silence that it read; held by "counts from its own start when it begins later in a wait that was answered"
  const silences = new Map((await tx.pendingEffects()).map((each) => [each.id, each.forgeSilence]));
  const silence = silences.get(id) ?? { since: now, firstFailure: keepBeginningOfFailure(why) };
  await tx.recordForgeSilence(id, silence);
  await tx.postponeEffect(id, nextForgeReadAt(silence.since, now, policy));
}

async function endAttemptWithoutForge(
  tx: WorkTransaction,
  { id, effect }: PendingEffect,
  { why }: SilenceOfForge,
): Promise<Attempt | undefined> {
  if (effect.kind !== "ReadTrunk") return { kind: "failed", why };
  await tx.completeEffect(id);
  return undefined;
}

export async function keepWaitingOrEndAttempt(
  app: Pick<Application, "clock" | "policy">,
  tx: WorkTransaction,
  pending: PendingEffect,
  ended: AttemptOrWait,
): Promise<Attempt | undefined> {
  if (ended.kind === "forge_silent") {
    const { state } = await logOf(tx, pending.stream);
    if (isAnswerOfForgeAwaited(state, pending.effect)) {
      await postponeUntilNextForgeRead(app, tx, pending, ended.why);
      return undefined;
    }
  }
  await tx.recordForgeSilence(pending.id);
  if (ended.kind === "waits") {
    await settleWaitForTrunk(tx, pending, ended.next);
    return undefined;
  }
  return ended.kind === "forge_silent" ? endAttemptWithoutForge(tx, pending, ended) : ended;
}
