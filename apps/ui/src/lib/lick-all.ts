import type { BacklogLane } from "@boros/shared";

/** The question asked before lick all starts over a lane (UI-56). */
export function lickAllQuestion(lane: BacklogLane): string {
  return `Are you sure you want to lick all cards in the ${lane} lane?`;
}

/** Asks the user with the browser's own confirm dialog. */
export function browserConfirm(question: string): boolean {
  return window.confirm(question);
}

/** Starts lick all over a lane only when the user confirms; returns whether it started. */
export function startLickAllConfirmed(
  lane: BacklogLane,
  start: (lane: BacklogLane) => void,
  confirm: (question: string) => boolean = browserConfirm,
): boolean {
  if (!confirm(lickAllQuestion(lane))) return false;
  start(lane);
  return true;
}
