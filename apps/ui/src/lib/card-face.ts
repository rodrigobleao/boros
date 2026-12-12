import { type Card, type CardPriority, cardPriority } from "@boros/shared";

/** The position tag a Ready card shows in its top-left corner (`#1`), or null when it has no place in the queue. */
export function positionTag(card: Pick<Card, "status" | "startQueue">): string | null {
  return card.status === "ready" && card.startQueue ? `#${card.startQueue.position}` : null;
}

/**
 * What the 'i' icon on a card says: the last attempt's error, or why a blocked card is blocked. Null (no icon) for a
 * card that never ran, one that is finished, or one with nothing to say.
 */
export function reasonNote(card: Pick<Card, "status" | "attemptCount" | "attemptNote">): string | null {
  if (card.status === "done" || card.status === "cancelled") return null;
  if (!card.attemptCount || !card.attemptNote) return null;
  return card.attemptNote;
}

/** Why the Ready cards are not starting, for the 'i' next to the column's count; null when they are, or none is Ready. */
export function readyHold(cards: readonly Pick<Card, "status" | "startHold">[]): string | null {
  return cards.find((c) => c.status === "ready" && c.startHold)?.startHold ?? null;
}

const PRIORITY_LOOK: Record<CardPriority, { label: string; className: string }> = {
  critical: { label: "critical", className: "border-danger bg-danger/10 text-danger" },
  high: { label: "high", className: "border-warning bg-warning/10 text-warning" },
  normal: { label: "normal", className: "border-border text-muted" },
  low: { label: "low", className: "border-border text-muted" },
};

/** A card's priority tag: its label and colour roles. */
export function priorityLook(card: Parameters<typeof cardPriority>[0]): { label: string; className: string } {
  return PRIORITY_LOOK[cardPriority(card)];
}
