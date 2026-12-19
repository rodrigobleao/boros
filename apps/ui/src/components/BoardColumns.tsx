import type { BacklogLane, Card } from "@boros/shared";
import clsx from "clsx";
import { createContext, type ReactElement, type ReactNode, useContext } from "react";
import { visibleColumns } from "../lib/backlog";
import { readyHold } from "../lib/card-face";
import { startLickAllConfirmed } from "../lib/lick-all";
import { STATUS_DOT, STATUS_TEXT } from "../lib/status";
import { InfoTip } from "./CardReason";

export function EmptyBoard({ onCreate }: { onCreate: () => void }): ReactElement<{ children: ReactNode }> {
  return (
    <div className="flex flex-col items-center gap-3 py-16 text-center">
      <p className="text-muted">No cards yet.</p>
      <button
        type="button"
        onClick={onCreate}
        className="rounded-xl bg-accent px-4 py-2 font-semibold text-on-accent hover:bg-accent-hover transition-colors"
      >
        Create new card
      </button>
    </div>
  );
}

/**
 * What the lanes' Lick all buttons do (UI-47). A context, so the board's loading wrapper need not know about it; the
 * lanes show no button without a `start`.
 */
export const LickAll = createContext<{ start?: (lane: BacklogLane) => void; busy: boolean }>({ busy: false });

/** The Ideas column the board shows before its other columns; null when the project has no idea. */
export const IdeasSlot = createContext<ReactNode>(null);

/**
 * Whether the board's columns are on screen (BoardBody shows them): not while the cards are unknown, nor while the
 * last card's cancellation still waits for the heart. The Ideas column is then shown on its own.
 */
export function boardShowsColumns(cards: Card[] | undefined, waiting: boolean): boolean {
  return cards !== undefined && !(waiting && cards.every((c) => c.status === "cancelled"));
}

/** A backlog lane's Lick all button (UI-47). */
export function LickAllButton({
  lane,
  start,
  busy,
  confirm,
}: {
  lane: BacklogLane;
  start: (lane: BacklogLane) => void;
  busy: boolean;
  /** Asks before starting; defaults to the browser's confirm (UI-56). */
  confirm?: (question: string) => boolean;
}): ReactElement<{ onClick: () => void }> {
  return (
    <button
      type="button"
      disabled={busy}
      onClick={() => startLickAllConfirmed(lane, start, confirm)}
      className="rounded-lg border border-border px-2 py-0.5 text-sm font-normal text-text hover:bg-highlight hover:text-hover transition-colors disabled:opacity-50"
    >
      Lick all
    </button>
  );
}

/** The board's columns that hold cards, or the empty state when none does. */
export function BoardColumns({
  cards,
  renderCard,
  onCreate,
  onLickAll,
  lickBusy,
}: {
  cards: Card[];
  renderCard: (card: Card) => ReactNode;
  onCreate: () => void;
  /** Starts lick all over a backlog lane; defaults to the LickAll context's. */
  onLickAll?: (lane: BacklogLane) => void;
  lickBusy?: boolean;
}): ReactElement {
  const lick = useContext(LickAll);
  const start = onLickAll ?? lick.start;
  const busy = lickBusy ?? lick.busy;
  const ideas = useContext(IdeasSlot);
  const columns = visibleColumns(cards);
  if (columns.length === 0 && !ideas) return <EmptyBoard onCreate={onCreate} />;
  return (
    <div className="flex gap-3">
      {ideas}
      {columns.length === 0 && <EmptyBoard onCreate={onCreate} />}
      {columns.map((column) => (
        <section key={column.key} className="w-72 shrink-0">
          <h2 className={clsx("mb-2 flex items-center gap-2 px-1 font-semibold", STATUS_TEXT[column.status])}>
            <span className={clsx("size-2 rounded-full", STATUS_DOT[column.status])} aria-hidden="true" />
            {column.label} <span className="font-normal text-muted">{column.cards.length}</span>
            {column.key === "ready" && readyHold(column.cards) && (
              <InfoTip text={readyHold(column.cards) ?? ""} label="Why the Ready cards are not starting" />
            )}
            {column.lane && start && <LickAllButton lane={column.lane} start={start} busy={busy} />}
          </h2>
          <div className="flex flex-col gap-2">{column.cards.map(renderCard)}</div>
        </section>
      ))}
    </div>
  );
}
