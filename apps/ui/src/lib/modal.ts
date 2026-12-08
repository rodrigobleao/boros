/** Keyboard and focus behaviour of a modal dialog (WAI-ARIA dialog pattern). */
export interface Focusable {
  focus: () => void;
  readonly isConnected: boolean;
}

/**
 * Where Tab must go to stay inside the dialog: the other end when it would leave from the first or the last element
 * (or from outside the list), null when the browser's own order already stays inside.
 */
export function trapTab<T>(focusables: readonly T[], active: unknown, shift: boolean): T | null {
  const from = shift ? focusables[0] : focusables.at(-1);
  const to = shift ? focusables.at(-1) : focusables[0];
  const inside = focusables.some((f) => f === active);
  return !inside || active === from ? (to ?? null) : null;
}

/** Give focus back when a dialog closes: to the first candidate still on the page. */
export function returnFocus(...candidates: Array<Focusable | null | undefined>): void {
  candidates.find((c) => c?.isConnected)?.focus();
}
