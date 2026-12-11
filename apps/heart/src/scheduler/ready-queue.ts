import { type Card, cardPriority, type QueueEntry } from "@boros/shared";
import { AGED_ROUNDS, type SchedulingInput, selectionOrder, unblockCount } from "./select";

/** A card of the queue with its title, for the lines rattle prints. */
export interface QueueLine extends QueueEntry {
  title: string;
}

/**
 * A project's Ready, unblocked cards in the order the scheduler considers them (selectionOrder), each with its
 * position and why it is there. `filter` leaves out cards the queue never shows (the heart's own cards).
 */
export function queueEntries(input: SchedulingInput, filter: (c: Card) => boolean = () => true): QueueLine[] {
  const waited = input.waited ?? new Map<string, number>();
  return selectionOrder(input, filter).map((card, i) => {
    const priority = cardPriority(card);
    const rank = card.rank ?? null;
    return {
      card: card.id,
      title: card.title,
      position: i + 1,
      priority,
      rank,
      reason: queueReason(card, priority, rank, unblockCount(card, input.cards), waited.get(card.id) ?? 0),
    };
  });
}

/** One line: the level, then what sets the card's place within it ('critical · rank 2', 'normal · unblocks 3 cards'). */
function queueReason(
  card: Card,
  priority: QueueEntry["priority"],
  rank: number | null,
  unblocks: number,
  waited: number,
): string {
  const parts: string[] = [priority === "critical" && card.type === "fix" ? "critical fix" : priority];
  if (rank !== null) parts.push(`rank ${rank}`);
  if (unblocks > 0) parts.push(`unblocks ${unblocks} card${unblocks === 1 ? "" : "s"}`);
  if (waited > AGED_ROUNDS) parts.push(`waited ${waited} rounds for its files`);
  return parts.join(" · ");
}

/** Rattle's lines for the next cards of the queue: position, id, title and reason. */
export function queueLines(entries: QueueLine[], max = 5): string[] {
  if (entries.length === 0) return [];
  const more = entries.length > max ? ` (${entries.length - max} more)` : "";
  return [
    `- next in the queue${more}:`,
    ...entries.slice(0, max).map((e) => `  ${e.position}. ${e.card} ${e.title} (${e.reason})`),
  ];
}
