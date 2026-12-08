import { type BacklogLane, CARD_STATUSES, type Card, type CardStatus } from "@boros/shared";

/** One column of the board: a backlog lane or a card status. */
export interface BoardColumn {
  key: BacklogLane | CardStatus;
  label: string;
  /** The status whose colours the column uses. */
  status: CardStatus;
  cards: Card[];
}

const LANE_LABEL: Record<BacklogLane, string> = { "near-term": "Near-term", "long-term": "Long-term" };

export const COLUMN_LABEL: Record<CardStatus, string> = {
  backlog: "Backlog",
  ready: "Ready",
  in_progress: "In progress",
  review: "In review",
  needs_decision: "Needs you",
  awaiting_approval: "Awaiting approval",
  merging: "Merging",
  blocked: "Blocked",
  done: "Done",
  cancelled: "Cancelled",
};

/**
 * The board's columns: Near-term first, then one column per status, with Long-term right before Done. Backlog
 * cards never show in Ready: the scheduler does not pick them until the head promotes them. Cancelled cards are
 * left out.
 */
export function boardColumns(cards: Card[]): BoardColumn[] {
  const lane = (key: BacklogLane): BoardColumn => ({
    key,
    label: LANE_LABEL[key],
    status: "backlog",
    cards: cards.filter((c) => c.status === "backlog" && (c.backlog ?? "near-term") === key),
  });
  const column = (status: CardStatus): BoardColumn => ({
    key: status,
    label: COLUMN_LABEL[status],
    status,
    cards: cards.filter((c) => c.status === status),
  });
  const open = CARD_STATUSES.filter((s) => s !== "backlog" && s !== "done" && s !== "cancelled");
  return [lane("near-term"), ...open.map(column), lane("long-term"), column("done")];
}

/** The columns the board renders: those that hold a card, in the board's order. */
export function visibleColumns(cards: Card[]): BoardColumn[] {
  return boardColumns(cards).filter((column) => column.cards.length > 0);
}
