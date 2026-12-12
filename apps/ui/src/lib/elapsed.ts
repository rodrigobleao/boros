/** How long an attempt has run: '1 h 05' from an hour on, '12 min' before it. */
export function formatElapsed(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, "0")}`;
}

export interface ElapsedClock {
  now: () => number;
  /** Calls `tick` every `ms` until the returned function is called. */
  every: (tick: () => void, ms: number) => () => void;
}

export const REFRESH_MS = 60_000;

export const realClock: ElapsedClock = {
  now: () => Date.now(),
  every: (tick, ms) => {
    const id = setInterval(tick, ms);
    return () => clearInterval(id);
  },
};

/** Reports the elapsed text of an attempt now and then once a minute; returns the stop function. */
export function watchElapsed(
  startedAt: string,
  clock: ElapsedClock,
  onChange: (text: string) => void,
): () => void {
  const start = Date.parse(startedAt);
  const text = (): string => formatElapsed(clock.now() - start);
  onChange(text());
  return clock.every(() => onChange(text()), REFRESH_MS);
}
