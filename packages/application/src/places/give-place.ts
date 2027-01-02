import { type CommandMeta, isWaitingForLastWord, type StreamId } from "@boros/kernel";
import { WaitGivenUp } from "../agent/closing.ts";
import { hasAgentBegun } from "../agent/start-of-agent.ts";
import { workOf } from "../agent/work.ts";
import { nameWorkInTrouble } from "../installation/processes-left.ts";
import { type CommandResult, handleCommand } from "../log/handle-command.ts";
import { logOf } from "../log/log.ts";
import { type SubjectOfTrouble, saidBy, subjectThatEnded } from "../log/troubles.ts";
import type { Application, PendingEffect, Work } from "../ports.ts";

type OrderToGivePlace = { readonly result: CommandResult; readonly toEnd: readonly PendingEffect[] };

function recordOrderToGivePlace(
  app: Application,
  meta: CommandMeta,
  stream: StreamId,
): Promise<OrderToGivePlace> {
  return app.store.transaction(async (tx) => {
    if (app.closing?.hasBegun()) throw new WaitGivenUp();
    const now = app.clock.now();
    const result = await handleCommand(app, tx, meta, stream, { type: "GivePlace", toldAt: now });
    const isNotTaken = result.kind === "rejected" || result.kind === "refused";
    // why: the stream may be at work again by the time the same command comes twice, in a session that nobody ordered to end; held by "ends nothing of the next session when the same command comes again"
    if (isNotTaken || !isWaitingForLastWord((await logOf(tx, stream)).state)) return { result, toEnd: [] };
    const toEnd = (await tx.pendingEffects()).filter((each) => each.stream === stream);
    for (const each of toEnd) if (!(await hasAgentBegun(tx, each))) await tx.postponeEffect(each.id, now);
    return { result, toEnd };
  });
}

async function describeWorkNotEnded(app: Application, work: Work): Promise<string[]> {
  try {
    await app.underWay.stop(work);
    return [];
  } catch (failure) {
    return [
      `To give a place to other work, ${nameWorkInTrouble(work)} was told to end, and it could not be ended: ${saidBy(failure)}`,
    ];
  }
}

export function subjectOfPlaceGiven(stream: StreamId): SubjectOfTrouble {
  return subjectThatEnded(`the place that the stream ${stream} gives`);
}

export async function endSessionForItsPlace(
  app: Application,
  meta: CommandMeta,
  stream: StreamId,
): Promise<CommandResult> {
  const { result, toEnd } = await recordOrderToGivePlace(app, meta, stream);
  const wrong: string[] = [];
  for (const work of toEnd.flatMap(workOf)) wrong.push(...(await describeWorkNotEnded(app, work)));
  if (toEnd.length > 0) app.troubles.tell(subjectOfPlaceGiven(stream), wrong);
  return result;
}
