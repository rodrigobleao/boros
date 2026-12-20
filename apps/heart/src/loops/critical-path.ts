import type { Card } from "@boros/shared";
import type { BudgetPolicy } from "../scheduler/budget-policy";
import { unproducedContracts, unproducedReason } from "../scheduler/preflight";
import { blockers, frozenContracts, orderReady, unblockCount } from "../scheduler/select";

/**
 * The ranked critical path of a project's Ready cards (HEART-33, ADR 0104): the order the scheduler starts them in
 * (scheduler/select.ts orderReady over the scheduler's own inputs: the error budget policy first, then priority, rank,
 * critical path, version, age), never a judgement of grooming, which may not change a priority. The nightly digest
 * shows it beside what grooming did, so the user sees the order the backlog it tidied will run in.
 */

/** One Ready card on the critical path, in the scheduler's order. */
export interface CriticalPathEntry {
  /** 1 for the card the scheduler starts first. */
  rank: number;
  card: string;
  title: string;
  /** How many open cards depend on it, directly or transitively. */
  unblocks: number;
  /**
   * Why it cannot start yet, as the scheduler sees it: a consumed contract no card produces (the tick skips it), each
   * unfinished dependency (a sole one in the merge queue does not hold it) and contract not frozen; empty: it can.
   */
  waitsFor: string[];
}

/** What the scheduler orders and holds Ready cards with, beyond the cards (Heart.schedulingInput). */
export interface CriticalPathInputs {
  /** The error budget policy in force (boros#1199): fixes before features while an SLO is burned. */
  budget?: BudgetPolicy;
  /** Cards waiting in the merge queue: a card whose sole dependency is there may start from its branch (FIX-57). */
  queued?: ReadonlySet<string>;
  /** Which Ready cards the path lists (the heart's own cards are not ranked); absent: every one. */
  ranked?: (card: Card) => boolean;
}

/** The most entries the digest lists: the head of the path is what matters, the rest is counted. */
export const CRITICAL_PATH_MAX = 10;

/** The project's Ready cards in the scheduler's order, each with what it unblocks and what it waits for. */
export function criticalPath(cards: Card[], inputs: CriticalPathInputs = {}): CriticalPathEntry[] {
  const byId = new Map(cards.map((c) => [c.id, c]));
  const frozen = frozenContracts(cards);
  const unproduced = unproducedContracts(cards);
  const ranked = inputs.ranked ?? (() => true);
  const ready = cards.filter((c) => c.status === "ready" && ranked(c));
  return orderReady(ready, cards, inputs.budget).map((card, i) => {
    const missing = unproduced.get(card.id);
    return {
      rank: i + 1,
      card: card.id,
      title: card.title,
      unblocks: unblockCount(card, cards),
      waitsFor: [
        ...(missing ? [`skipped: ${unproducedReason(missing)}`] : []),
        ...blockers(card, byId, frozen, inputs.queued),
      ],
    };
  });
}

/** The critical path as digest lines: the first `CRITICAL_PATH_MAX` entries, then how many more. */
export function criticalPathText(
  path: CriticalPathEntry[],
  show: (text: string) => string = (t) => t,
): string[] {
  if (path.length === 0) return [];
  const lines = [`Critical path (${path.length} Ready):`];
  for (const e of path.slice(0, CRITICAL_PATH_MAX)) {
    const unblocks = e.unblocks > 0 ? `, unblocks ${e.unblocks}` : "";
    const waits = e.waitsFor.length > 0 ? `, waits for ${e.waitsFor.join(", ")}` : "";
    lines.push(show(`  ${e.rank}. ${e.card} ${e.title}${unblocks}${waits}`));
  }
  const more = path.length - CRITICAL_PATH_MAX;
  if (more > 0) lines.push(`  … and ${more} more`);
  return lines;
}
