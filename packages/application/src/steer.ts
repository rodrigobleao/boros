import type { CommandMeta, StreamCommand, StreamId } from "@boros/kernel";
import { type CommandResult, handleCommand } from "./handle-command.ts";
import type { Application, PendingEffect } from "./ports.ts";
import { workOf } from "./work.ts";

/** What whoever answers for the work may tell a stream: stop, go on, or enter the trunk. */
export type Steering = Extract<
  StreamCommand,
  { readonly type: "CancelStream" | "ResumeStream" | "AuthorizeStream" }
>;

type Cancelled = { readonly result: CommandResult; readonly givenUp: readonly PendingEffect[] };

/**
 * Parks a stream and gives up what it was waiting for, in one transaction: an effect that is no
 * longer pending is never carried out, whatever happens to this process next.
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
    if (result.kind !== "accepted") return { result, givenUp: [] };
    for (const each of waitedFor) await tx.completeEffect(each.id);
    return { result, givenUp: waitedFor };
  });
}

/**
 * Takes to a stream what whoever answers for it says. Going on and entering the trunk are recorded,
 * and the work follows when boros next works. Stopping is more: once it is recorded, the work that
 * was under way for the stream is ended, and what had not started never will.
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
  const { result, givenUp } = await cancelIn(app, meta, stream, command);
  for (const work of givenUp.flatMap(workOf)) await app.underWay.stop(work);
  return result;
}
