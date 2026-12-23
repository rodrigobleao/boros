import type { CommandMeta, StreamCommand, StreamId } from "@boros/kernel";
import { type CommandResult, handleCommand } from "./handle-command.ts";
import { stateOf } from "./history.ts";
import type { Application, PendingEffect } from "./ports.ts";
import { workOf } from "./work.ts";

/** What whoever answers for the work may tell a stream: stop, go on, or enter the trunk. */
export type Steering = Extract<
  StreamCommand,
  { readonly type: "CancelStream" | "ResumeStream" | "AuthorizeStream" }
>;

type Cancelled = { readonly result: CommandResult; readonly toStop: readonly PendingEffect[] };

/**
 * Tells a stream to stop, and answers what it was waiting for, whose work is to be ended. A stream
 * that is parked at once gives that up in the same transaction: an effect that is no longer pending
 * is never carried out, whatever happens to this process next. A stream that an agent works for
 * keeps waiting for it: the work is stopped, and its last word is what parks the stream. An effect
 * that waits for its next try after a failed one is due at once, so the stream does not wait out the
 * pause for that last word.
 */
function cancelIn(
  app: Application,
  meta: CommandMeta,
  stream: StreamId,
  command: Steering,
): Promise<Cancelled> {
  return app.store.transaction(async (tx) => {
    const pending = await tx.pendingEffects();
    const waitedFor = pending.filter((each) => each.stream === stream && "ask" in each.effect);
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
