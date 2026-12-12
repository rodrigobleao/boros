import { type BacklogLane, CARD_STATUSES, type Card, type CardStatus } from "@boros/shared";

/** One column of the board: a backlog lane or a card status. */
export interface BoardColumn {
  key: BacklogLane | CardStatus;
  label: string;
  /** Set on a backlog lane's column: the lane `Lick all` starts over (UI-47). */
  lane?: BacklogLane;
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
 * The board's columns: Near-term first, then one column per status, with Long-term right before Done. Backlog cards
 * never show in Ready: the scheduler does not pick them until the head promotes them. Ready lists its cards in the
 * heart's start order (UI-47). Done lists the newest finished card first. Cancelled cards are left out.
 */
export function boardColumns(cards: Card[]): BoardColumn[] {
  const lane = (key: BacklogLane): BoardColumn => ({
    key,
    label: LANE_LABEL[key],
    lane: key,
    status: "backlog",
    cards: cards.filter((c) => c.status === "backlog" && (c.backlog ?? "near-term") === key),
  });
  const column = (status: CardStatus): BoardColumn => ({
    key: status,
    label: COLUMN_LABEL[status],
    status,
    cards: cards.filter((c) => c.status === status),
  });
  const done = column("done");
  const open = CARD_STATUSES.filter((s) => s !== "backlog" && s !== "done" && s !== "cancelled");
  return [
    lane("near-term"),
    ...open.map((s) => {
      const col = column(s);
      return s === "ready" ? { ...col, cards: inRunOrder(col.cards) } : col;
    }),
    lane("long-term"),
    { ...done, cards: newestFirst(done.cards) },
  ];
}

/** Ready cards in the heart's start order; a card with no place in its queue goes last, in the order it came. */
function inRunOrder(cards: Card[]): Card[] {
  const place = (c: Card): number => c.startQueue?.position ?? Number.POSITIVE_INFINITY;
  return cards
    .map((c, i) => ({ c, i }))
    .sort((a, b) => (place(a.c) === place(b.c) ? a.i - b.i : place(a.c) < place(b.c) ? -1 : 1))
    .map((x) => x.c);
}

/**
 * Finished cards, newest first by when boros recorded them done; cards with no recorded time come last, in the
 * order they came in.
 */
function newestFirst(cards: Card[]): Card[] {
  const time = (c: Card): number => (c.doneAt ? Date.parse(c.doneAt) : Number.NaN);
  return [...cards].sort((a, b) => {
    const ta = time(a);
    const tb = time(b);
    if (Number.isNaN(ta)) return Number.isNaN(tb) ? 0 : 1;
    if (Number.isNaN(tb)) return -1;
    return tb - ta;
  });
}

/** The columns the board renders: those that hold a card, in the board's order. */
export function visibleColumns(cards: Card[]): BoardColumn[] {
  return boardColumns(cards).filter((column) => column.cards.length > 0);
}
