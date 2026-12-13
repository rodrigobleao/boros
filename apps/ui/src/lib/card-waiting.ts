import type { Card } from "@boros/shared";
import { formatElapsed } from "./elapsed";

/** What the board shows of a card that is not moving (UI-54), or null for one that moves or has no waiting state. */
export interface WaitingView {
  /** Why the card waits, with the time waited and the card that fixes the cause. */
  text: string;
}

export function waitingView(card: Card, now: number): WaitingView | null {
  const w = card.waiting;
  if (!w || (card.status !== "in_progress" && card.status !== "review")) return null;
  const waited = formatElapsed(now - Date.parse(w.since));
  const fix = w.fixedBy ? `; ${w.fixedBy} fixes it` : "";
  return { text: `Waiting ${waited}: ${w.reason}${fix}` };
}
