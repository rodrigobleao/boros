import { type ReactElement, useEffect, useState } from "react";
import { type ElapsedClock, formatElapsed, realClock, watchElapsed } from "../lib/elapsed";

/**
 * An 'i' icon with a tooltip: hover shows the text, a tap on a touch screen opens it (and a second tap closes it).
 * Sits above a card's covering button, so the card's details do not open.
 */
export function InfoTip({ text, label }: { text: string; label: string }): ReactElement {
  const [open, setOpen] = useState(false);
  return (
    <span className="relative inline-block align-middle">
      <button
        type="button"
        title={text}
        aria-label={label}
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="relative inline-flex size-4 cursor-pointer items-center justify-center rounded-full border border-border text-xs leading-none text-muted hover:text-hover hover:border-hover transition-colors"
      >
        i
      </button>
      {open && (
        <span
          role="tooltip"
          className="absolute top-5 left-0 z-10 w-64 rounded-lg border border-border bg-surface p-2 text-xs font-normal text-text shadow-lg"
        >
          {text}
        </span>
      )}
    </span>
  );
}

/** How long the card's attempt has run, refreshed once a minute. */
export function ElapsedTimer({
  startedAt,
  clock = realClock,
}: {
  startedAt: string;
  clock?: ElapsedClock;
}): ReactElement {
  const [text, setText] = useState(() => formatElapsed(clock.now() - Date.parse(startedAt)));
  useEffect(() => watchElapsed(startedAt, clock, setText), [startedAt, clock]);
  return (
    <span title="How long this attempt has run" className="tabular-nums text-muted">
      {text}
    </span>
  );
}
