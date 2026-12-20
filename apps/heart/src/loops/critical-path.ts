import type { Card } from "@boros/shared";
import { blockers, frozenContracts, orderReady, unblockCount } from "../scheduler/select";

/**
 * The ranked critical path of a project's Ready cards (HEART-33, ADR 0104): the order the scheduler starts them in
 * (scheduler/select.ts orderReady: priority, rank, critical path, version, age), never a judgement of grooming, which
 * may not change a priority. The nightly digest shows it beside what grooming did, so the user sees the order the
 * backlog it tidied will run in.
 */

/** One Ready card on the critical path, in the scheduler's order. */
export interface CriticalPathEntry {
  /** 1 for the card the scheduler starts first. */
  rank: number;
  card: string;
  title: string;
  /** How many open cards depend on it, directly or transitively. */
  unblocks: number;
  /** What it still waits for (unfinished dependencies, contracts not frozen); empty when it can start. */
  waitsFor: string[];
}

/** The most entries the digest lists: the head of the path is what matters, the rest is counted. */
export const CRITICAL_PATH_MAX = 10;

/** The project's Ready cards in the scheduler's order, each with what it unblocks and what it waits for. */
export function criticalPath(cards: Card[]): CriticalPathEntry[] {
  const byId = new Map(cards.map((c) => [c.id, c]));
  const frozen = frozenContracts(cards);
  const ready = cards.filter((c) => c.status === "ready");
  return orderReady(ready, cards).map((card, i) => ({
    rank: i + 1,
    card: card.id,
    title: card.title,
    unblocks: unblockCount(card, cards),
    waitsFor: blockers(card, byId, frozen),
  }));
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
