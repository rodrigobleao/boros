import { BACKLOG_LANES, type BacklogLane, CARD_STATUSES, type Card, type CardStatus } from "@boros/shared";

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
  blocked: "Blocked",
  done: "Done",
  cancelled: "Cancelled",
};

/**
 * The board's columns: the backlog's two lanes first, then one column per status. Backlog cards never show in
 * Ready: the scheduler does not pick them until the head promotes them. Cancelled cards are left out.
 */
export function boardColumns(cards: Card[]): BoardColumn[] {
  const lanes = BACKLOG_LANES.map((lane) => ({
    key: lane,
    label: LANE_LABEL[lane],
    status: "backlog" as const,
    cards: cards.filter((c) => c.status === "backlog" && (c.backlog ?? "near-term") === lane),
  }));
  const statuses = CARD_STATUSES.filter((s) => s !== "backlog" && s !== "cancelled").map((status) => ({
    key: status,
    label: COLUMN_LABEL[status],
    status,
    cards: cards.filter((c) => c.status === status),
  }));
  return [...lanes, ...statuses];
}
