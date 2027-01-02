import { WaitGivenUp } from "../agent/closing.ts";
import { isStillPending } from "../agent/work.ts";
import { recordThatIntegrationBegan } from "../merge/entry-line.ts";
import { isToBeTakenBackFirst } from "../merge/take-back-from-other.ts";
import { type IdsOfPauses, isEffectHeldByPause, readIdsOfPauses } from "../orders/pauses-of-project.ts";
import type { Application, PendingEffect } from "../ports.ts";
import { type TurnInEntryBatch, takeTurnInEntryBatch } from "./put-in-entry-batch.ts";
import { isHeldByStoppedQueue } from "./stopped-queue.ts";

export type EffectTakenUp = {
  readonly pending: PendingEffect;
  readonly pausesKnown: IdsOfPauses;
  readonly isTakenBackFirst: boolean;
  readonly turn: TurnInEntryBatch;
};

export function takeUpEffectIfStillWanted(
  app: Pick<Application, "closing" | "policy" | "store">,
  pending: PendingEffect,
): Promise<EffectTakenUp | undefined> {
  return app.store.transaction(async (tx) => {
    if (app.closing?.hasBegun()) throw new WaitGivenUp();
    // why: a report may stop the queue after the pass read this effect and before this moment; held by "is not carried out when the queue stopped after it was read, and is once the stop is over"
    if (await isHeldByStoppedQueue(tx, pending)) return undefined;
    // why: a pause may be given after the pass read this effect and before this moment; held by "is not carried out when the pause came after the pass read it, and is once the pause is over"
    if (await isEffectHeldByPause(tx, pending)) return undefined;
    if (!(await isStillPending(tx, pending))) return undefined;
    const turn = await takeTurnInEntryBatch(tx, pending, app.policy);
    if (turn === undefined) return undefined;
    // why: until all of a batch begin to enter at once, a cancel of any of them still undoes it; held by "is undone by a cancel of any of them that comes right before they begin to enter: %s"
    if (turn.kind !== "enters_with_others") await recordThatIntegrationBegan(tx, pending);
    const pausesKnown = await readIdsOfPauses(tx, pending.origin);
    const isTakenBackFirst = await isToBeTakenBackFirst(tx, pending, app.policy);
    return { pending, pausesKnown, isTakenBackFirst, turn };
  });
}
