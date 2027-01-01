import { roundAnsweredBy, type StreamId } from "@boros/kernel";
import { leaveWaitForTrunk } from "../gates/wait-for-trunk.ts";
import { logOf } from "../log/log.ts";
import type { PendingEffect, WorkTransaction } from "../ports.ts";

export async function dropEffectsNoLongerAwaited(
  tx: WorkTransaction,
  stream: StreamId,
): Promise<PendingEffect[]> {
  const { state } = await logOf(tx, stream);
  const dropped = (await tx.pendingEffects()).filter(
    (each) =>
      each.stream === stream && "ask" in each.effect && roundAnsweredBy(state, each.effect.ask) === undefined,
  );
  for (const each of dropped) {
    await leaveWaitForTrunk(tx, each);
    await tx.completeEffect(each.id);
  }
  return dropped;
}
