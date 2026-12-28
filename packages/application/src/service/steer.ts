import type { CommandMeta, StreamCommand, StreamId } from "@boros/kernel";
import { workOf } from "../agent/work.ts";
import { type CommandResult, handleCommand } from "../log/handle-command.ts";
import { stateOf } from "../log/history.ts";
import { hasIntegrationBegun } from "../merge/entry-line.ts";
import type { Application, PendingEffect } from "../ports.ts";

/** What whoever answers for the work may tell a stream: stop, go on, or enter the trunk. */
export type Steering =
  CancelOrder | Extract<StreamCommand, { readonly type: "ResumeStream" | "AuthorizeStream" }>;

type CancelOrder = Omit<Extract<StreamCommand, { readonly type: "CancelStream" }>, "integrationNotBegun">;

type Cancelled = { readonly result: CommandResult; readonly toStop: readonly PendingEffect[] };

function cancelIn(
  app: Application,
  meta: CommandMeta,
  stream: StreamId,
  order: CancelOrder,
): Promise<Cancelled> {
  return app.store.transaction(async (tx) => {
    const pending = await tx.pendingEffects();
    const waitedFor = pending.filter((each) => each.stream === stream && "ask" in each.effect);
    const notBegun = waitedFor.some((each) => !hasIntegrationBegun(each));
    const command = notBegun ? ({ ...order, integrationNotBegun: true } as const) : order;
    const result = await handleCommand(app, tx, meta, stream, command);
    if (result.kind !== "accepted") return { result, toStop: [] };
    const parked = stateOf(await tx.eventsOf(stream)).status === "parked";
    if (parked) for (const each of waitedFor) await tx.completeEffect(each.id);
    // What waits for its next try is under way nowhere: its try comes now, and is refused as stopped work.
    for (const each of waitedFor) await tx.postponeEffect(each.id, app.clock.now());
    return { result, toStop: waitedFor };
  });
}

/**
 * Takes to a stream what whoever answers for it says. Going on and entering the trunk are recorded,
 * and the work follows when boros next works. Stopping is more: once it is recorded, the work that
 * was under way for the stream is told to stop and given a moment to say what it consumed, and what
 * had not started never will.
 */
export async function steer(
  app: Application,
  meta: CommandMeta,
  stream: StreamId,
  command: Steering,
): Promise<CommandResult> {
  if (command.type !== "CancelStream") {
    return app.store.transaction((tx) => handleCommand(app, tx, meta, stream, command));
  }
  const { result, toStop } = await cancelIn(app, meta, stream, command);
  for (const work of toStop.flatMap(workOf)) await app.underWay.stop(work);
  return result;
}
