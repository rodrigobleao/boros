import type { ReactElement } from "react";

/** The shape of the board while its cards are loaded for the first time. */
export function BoardSkeleton(): ReactElement {
  return (
    <div role="status" aria-label="Loading the board" className="flex animate-pulse gap-3">
      {[3, 2, 1].map((cards) => (
        <div key={cards} className="flex w-72 shrink-0 flex-col gap-2">
          <div className="mx-1 h-5 w-24 rounded bg-surface" />
          {Array.from({ length: cards }, (_, i) => `card-${i}`).map((key) => (
            <div key={key} className="h-24 rounded-xl border border-border bg-surface" />
          ))}
        </div>
      ))}
    </div>
  );
}
