import type { Card } from "@boros/shared";
import clsx from "clsx";
import type { ReactElement, ReactNode } from "react";
import { visibleColumns } from "../lib/backlog";
import { STATUS_DOT, STATUS_TEXT } from "../lib/status";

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

/** The board's columns that hold cards, or the empty state when none does. */
export function BoardColumns({
  cards,
  renderCard,
  onCreate,
}: {
  cards: Card[];
  renderCard: (card: Card) => ReactNode;
  onCreate: () => void;
}): ReactElement {
  const columns = visibleColumns(cards);
  if (columns.length === 0) return <EmptyBoard onCreate={onCreate} />;
  return (
    <div className="flex gap-3">
      {columns.map((column) => (
        <section key={column.key} className="w-72 shrink-0">
          <h2 className={clsx("mb-2 flex items-center gap-2 px-1 font-semibold", STATUS_TEXT[column.status])}>
            <span className={clsx("size-2 rounded-full", STATUS_DOT[column.status])} aria-hidden="true" />
            {column.label} <span className="font-normal text-muted">{column.cards.length}</span>
          </h2>
          <div className="flex flex-col gap-2">{column.cards.map(renderCard)}</div>
        </section>
      ))}
    </div>
  );
}
