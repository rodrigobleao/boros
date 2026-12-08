import type { Card } from "@boros/shared";
import type { ReactElement, ReactNode } from "react";
import { BoardColumns } from "./BoardColumns";
import { BoardSkeleton } from "./BoardSkeleton";

/**
 * The board's cards as far as they are known: a skeleton until the first ones arrive, nothing when they could not be
 * loaded, and nothing while the last card's cancellation still waits for the heart (`waiting`).
 */
export function BoardBody({
  cards,
  failed,
  waiting = false,
  renderCard,
  onCreate,
}: {
  /** undefined: neither kept from an earlier visit nor loaded yet. */
  cards: Card[] | undefined;
  failed: boolean;
  waiting?: boolean;
  renderCard: (card: Card) => ReactNode;
  onCreate: () => void;
}): ReactElement | null {
  if (!cards) return failed ? null : <BoardSkeleton />;
  if (waiting && cards.every((c) => c.status === "cancelled")) return null;
  return <BoardColumns cards={cards} renderCard={renderCard} onCreate={onCreate} />;
}
