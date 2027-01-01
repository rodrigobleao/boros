import type { CommitId, EffectId } from "@boros/kernel";
import { ForgeGaveNoAnswer } from "../gates/remote-checks.ts";
import type { PendingEffect, WorkStore } from "../ports.ts";
import { readPendingEffects } from "./silent-forge.ts";
import type { FakeWorld } from "./world.ts";

export const PUSH_WITHOUT_ANSWER = "The remote did not take what a stream offers to its checks.";

export type FateOfPush = "answered" | "lost_on_the_way" | "taken_without_answer";

export function recordRoundsReceived(
  { world, store }: { readonly world: FakeWorld; readonly store: WorkStore },
  decideFate: (wait: PendingEffect) => FateOfPush = () => "answered",
): ReadonlyMap<EffectId, ReadonlySet<CommitId>> {
  const receivedInWaits = new Map<EffectId, Set<CommitId>>();
  const { offer } = world;
  world.offer = async (project, stream, commit) => {
    const pending = await readPendingEffects({ store });
    const wait = pending.find((each) => each.stream === stream && each.effect.kind === "AwaitChecks");
    if (wait === undefined) return offer(project, stream, commit);
    const fate = decideFate(wait);
    if (fate === "lost_on_the_way") throw new ForgeGaveNoAnswer(PUSH_WITHOUT_ANSWER);
    await offer(project, stream, commit);
    receivedInWaits.set(wait.id, new Set([...(receivedInWaits.get(wait.id) ?? []), commit]));
    if (fate === "taken_without_answer") throw new ForgeGaveNoAnswer(PUSH_WITHOUT_ANSWER);
  };
  return receivedInWaits;
}
