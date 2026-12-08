import type { Card } from "@boros/shared";
import { orderReady } from "./select";

/** A fix marked critical: it goes first in the queue, and only it may take the express slot. */
export function isCriticalFix(card: Card): boolean {
  return card.type === "fix" && card.priorityCritical;
}

/**
 * The running card a fix for a bug that blocks every card pauses when no slot is free and the express slot is taken:
 * the one the scheduler would have picked last (no critical path, highest version, newest), never a critical fix.
 * `all` is the project's cards, which give each candidate its critical-path weight.
 */
export function pickPreemptable(candidates: Card[], all: Card[]): Card | undefined {
  return orderReady(
    candidates.filter((c) => !isCriticalFix(c)),
    all,
  ).at(-1);
}
