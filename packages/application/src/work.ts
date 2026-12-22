import { EffectIdSchema } from "@boros/kernel";
import type { Application, PendingEffect, Work } from "./ports.ts";
import type { EffectRef } from "./run-contract.ts";

/** What the round of setup of a run is called: the name of the run, marked. */
const SETUP_SUFFIX = "-setup";

/** The round of commands that makes the workspace of a run ready, which is named after the run. */
export function setupOf(pending: Pick<PendingEffect, "stream" | "id">): EffectRef {
  return { stream: pending.stream, id: EffectIdSchema.parse(`${pending.id}${SETUP_SUFFIX}`) };
}

/**
 * What carrying out an effect starts outside boros: a session of an agent, a round of gates, or
 * both, since a run is preceded by the commands that make its workspace ready. The effects that
 * only touch the repository start nothing that goes on by itself.
 */
export function workOf(pending: PendingEffect): Work[] {
  const ref = { stream: pending.stream, id: pending.id };
  switch (pending.effect.kind) {
    case "ExecuteRun":
      return [
        { kind: "gates", ref: setupOf(pending) },
        { kind: "run", ref },
      ];
    case "PlanWork":
    case "ReviewChange":
      return [{ kind: "run", ref }];
    case "RunGates":
      return [{ kind: "gates", ref }];
    default:
      return [];
  }
}

function nameOf(work: Work): string {
  return `${work.kind} ${work.ref.stream} ${work.ref.id}`;
}

/**
 * Ends everything under way that no pending effect waits for, and answers how much that was. A
 * boros that died right after it recorded that a stream was cancelled leaves such work behind. The
 * next one to start ends it before it starts anything, so that a stream never has two pieces of
 * work in its workspace.
 */
export async function stopStrays(app: Pick<Application, "store" | "underWay">): Promise<number> {
  const pending = await app.store.transaction((tx) => tx.pendingEffects());
  const waitedFor = new Set(pending.flatMap(workOf).map(nameOf));
  const strays = (await app.underWay.list()).filter((work) => !waitedFor.has(nameOf(work)));
  for (const work of strays) await app.underWay.stop(work);
  return strays.length;
}
