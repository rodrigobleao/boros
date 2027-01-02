import { InstantSchema, isWaitingForLastWord } from "@boros/kernel";
import { logOf } from "../log/log.ts";
import type { Application, PendingEffect, WorkTransaction } from "../ports.ts";
import { WaitGivenUp } from "./closing.ts";

const AGENT_BEGAN_AND_DUE_AT_ONCE = InstantSchema.parse(0);

async function throwIfRunToldToEnd(
  tx: Pick<WorkTransaction, "eventsOf">,
  { stream, id }: PendingEffect,
): Promise<void> {
  if (isWaitingForLastWord((await logOf(tx, stream)).state))
    throw new Error(`The run ${id} of the stream ${stream} was told to end, and does not start.`);
}

// why: the folder may hold the work of an agent that was ended without a report, and opening it again may put that work aside; held by "keeps the work of a run that was ended without a report when boros died before it heard so"
export function refuseRunToldToEnd(app: Pick<Application, "store">, pending: PendingEffect): Promise<void> {
  return app.store.transaction((tx) => throwIfRunToldToEnd(tx, pending));
}

// why: a pause that came between this record and the start would leave an agent said to have begun that never did; held by "lets no session, round or question at the remote begin, records no answer of one, and costs nothing once lifted: transaction %i"
export function recordThatAgentBegins(
  app: Pick<Application, "store" | "closing" | "giveUpIfPaused">,
  pending: PendingEffect,
): Promise<void> {
  return app.store.transaction(async (tx) => {
    if (app.closing?.hasBegun()) throw new WaitGivenUp();
    await app.giveUpIfPaused?.(tx);
    await throwIfRunToldToEnd(tx, pending);
    await tx.postponeEffect(pending.id, AGENT_BEGAN_AND_DUE_AT_ONCE);
  });
}

export async function hasAgentBegun(
  tx: Pick<WorkTransaction, "pendingEffects">,
  { id }: PendingEffect,
): Promise<boolean> {
  const pending = await tx.pendingEffects();
  return pending.some((each) => each.id === id && each.retryAt === AGENT_BEGAN_AND_DUE_AT_ONCE);
}
