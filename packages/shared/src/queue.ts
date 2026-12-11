import { z } from "zod";
import { Card, CardPriority, CardRank } from "./domain";

/** One card's place in a project's queue, and why it is there. */
export const QueueEntry = z.object({
  /** The card's id. */
  card: Card.shape.id,
  /** 1 for the card that goes first. */
  position: z.number().int().positive(),
  priority: CardPriority,
  rank: CardRank,
  /** Why the card holds this position, in a sentence. */
  reason: z.string(),
});
export type QueueEntry = z.infer<typeof QueueEntry>;
