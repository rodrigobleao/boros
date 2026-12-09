import type { Card } from "@boros/shared";
import { orderReady } from "./select";

/**
 * A fix marked critical: only it may take the express slot, and it is never paused for another card. This stays
 * fix-only on purpose (FIX-111): the express slot runs beside the full agent slots to repair a bug quickly, while a
 * critical card of another type adds work and waits for a normal slot, at the head of the queue (see orderReady).
 */
export function isCriticalFix(card: Card): boolean {
  return card.type === "fix" && card.priorityCritical;
}

/**
 * The running card a fix for a bug that blocks every card pauses when no slot is free and the express slot is taken:
 * the one the scheduler would have picked last (not critical, no critical path, highest version, newest), never a
 * critical fix: a fix is about a bug, so pausing it would keep the bug in place. A critical card of another type may be
 * paused, but only after every non-critical one.
 * `all` is the project's cards, which give each candidate its critical-path weight.
 */
export function pickPreemptable(candidates: Card[], all: Card[]): Card | undefined {
  return orderReady(
    candidates.filter((c) => !isCriticalFix(c)),
    all,
  ).at(-1);
}
