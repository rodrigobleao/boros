import { areBothRoundsAwaited, isInFlight, type StreamState } from "@boros/kernel";
import { stopWorkOfEffects } from "../agent/work.ts";
import { handleCommand, systemCommandMeta } from "../log/handle-command.ts";
import { readOpenStreams } from "../log/open-streams.ts";
import { isRoundOfUnheldGates, isWaitForRemote } from "../merge/sides-of-entry.ts";
import type { Application, PendingEffect } from "../ports.ts";
import { dropEffectsNoLongerAwaited } from "./effects-no-longer-awaited.ts";

const STRANDED = "The stream waited for an answer that nothing was going to give.";

function findAskThatNothingAnswers(
  state: StreamState,
  pending: readonly PendingEffect[],
): number | undefined {
  if (!isInFlight(state)) return undefined;
  const waiting: { readonly status: StreamState["status"]; readonly ask?: number } = state;
  if (!areBothRoundsAwaited(state)) return pending.length === 0 ? waiting.ask : undefined;
  if (!pending.some(isWaitForRemote)) return state.ask;
  return pending.some(isRoundOfUnheldGates) ? undefined : state.unheld.ask;
}

export async function releaseStranded(app: Application): Promise<number> {
  const { released, dropped } = await app.store.transaction(async (tx) => {
    const pending = await tx.pendingEffects();
    let released = 0;
    const dropped: PendingEffect[] = [];
    for (const { id, state, origin } of await readOpenStreams(tx, app.troubles)) {
      const ofStream = pending.filter(({ stream }) => stream === id);
      const ask = findAskThatNothingAnswers(state, ofStream);
      if (ask === undefined) continue;
      const report = { type: "ReportEffectFailure", ask, why: STRANDED } as const;
      await handleCommand(app, tx, systemCommandMeta(app, origin), id, report);
      dropped.push(...(await dropEffectsNoLongerAwaited(tx, id)));
      released += 1;
    }
    return { released, dropped };
  });
  await stopWorkOfEffects(app, dropped);
  return released;
}
