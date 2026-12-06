import type { BacklogLane, Card } from "@boros/shared";

const ORDER_LINE = /\bOrder\s+(\d+)\s+of\s+the\s+backlog\s+sequence\b/i;

/** The position a backlog card's description gives it ("Order N of the backlog sequence"), or null. */
export function backlogOrder(description: string | undefined): number | null {
  const match = description ? ORDER_LINE.exec(description) : null;
  return match ? Number(match[1]) : null;
}

/** A backlog card's lane: a card without one is near-term (ADR 0020). */
export function laneOf(card: Pick<Card, "backlog">): BacklogLane {
  return card.backlog ?? "near-term";
}

/**
 * The backlog cards of a lane in the order `lick all` interviews them (ADR 0030): those with an "Order N of the
 * backlog sequence" line first, by N; then the others, oldest first.
 */
export function interviewOrder(cards: readonly Card[], lane: BacklogLane): Card[] {
  const age = (c: Card) => [c.createdAt, c.issue?.number ?? Number.MAX_SAFE_INTEGER] as const;
  return cards
    .filter((c) => c.status === "backlog" && laneOf(c) === lane)
    .map((card) => ({ card, order: backlogOrder(card.description) }))
    .sort((a, b) => {
      if (a.order !== null && b.order !== null && a.order !== b.order) return a.order - b.order;
      if (a.order !== null && b.order === null) return -1;
      if (a.order === null && b.order !== null) return 1;
      const [ca, ia] = age(a.card);
      const [cb, ib] = age(b.card);
      return ca === cb ? ia - ib || a.card.id.localeCompare(b.card.id) : ca.localeCompare(cb);
    })
    .map((x) => x.card);
}
