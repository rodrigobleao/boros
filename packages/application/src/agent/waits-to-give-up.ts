import type { Effect } from "@boros/kernel";
import type { HearTelling, SubjectOfTrouble, TroublesOfBoros } from "../log/troubles.ts";
import { type IdsOfPauses, isAnswerHeldByPause } from "../orders/pauses-of-project.ts";
import type { PendingEffect } from "../ports.ts";
import { WorkDropped } from "./closing.ts";
import { type GiveUpIfPaused, type PauseOverWork, watchForPause } from "./waits-under-pause.ts";
import { isStillPending } from "./work.ts";

const SHORT_ORDERS_TO_REPOSITORY: ReadonlySet<Effect["kind"]> = new Set([
  "SealStep",
  "AssessChange",
  "Integrate",
]);

export function isShortOrderThatEnded(
  { effect }: PendingEffect,
  { kind }: { readonly kind: "done" | "failed" | "waits" | "forge_silent" },
): boolean {
  return kind === "done" && SHORT_ORDERS_TO_REPOSITORY.has(effect.kind);
}

export class TroublesHeldBack implements TroublesOfBoros {
  private held: Parameters<HearTelling>[] = [];
  private readonly troubles: TroublesOfBoros;

  constructor(troubles: TroublesOfBoros) {
    this.troubles = troubles;
  }

  tell(subject: SubjectOfTrouble, wrong: readonly string[]): void {
    this.held.push([subject, wrong]);
  }

  hearEachTelling(hear: HearTelling): () => void {
    return this.troubles.hearEachTelling(hear);
  }

  tellWhatWasHeldBack(): void {
    const held = this.held;
    this.held = [];
    for (const [subject, wrong] of held) this.troubles.tell(subject, wrong);
  }
}

export type GiveUpWaits = Pick<PauseOverWork, "forbidsStart"> & {
  readonly ifDropped: GiveUpIfPaused;
  readonly ifDroppedOrPaused: GiveUpIfPaused;
};

export function giveUpWaitsOfEffect(
  pending: PendingEffect,
  pausesKnown: IdsOfPauses,
  troubles: TroublesHeldBack,
): GiveUpWaits {
  const { forbidsStart, giveUpIfPaused } = watchForPause(
    { origin: pending.origin, known: pausesKnown },
    (tx) => isAnswerHeldByPause(tx, pending, pausesKnown),
  );
  const ifDropped: GiveUpIfPaused = async (tx) => {
    if (!(await isStillPending(tx, pending))) throw new WorkDropped();
    troubles.tellWhatWasHeldBack();
  };
  const ifDroppedOrPaused: GiveUpIfPaused = async (tx) => {
    await ifDropped(tx);
    await giveUpIfPaused(tx);
  };
  return { forbidsStart, ifDropped, ifDroppedOrPaused };
}
