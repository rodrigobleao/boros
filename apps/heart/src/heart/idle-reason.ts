import type { CardStatus, IdleReason } from "@boros/shared";
import type { EatState } from "../feast/economy";

/** What the scheduler's decision rests on, read from the heart by the caller. */
export interface IdleInput {
  cards: readonly CardStatus[];
  /** A fang is running in the project. */
  running: boolean;
  offline: boolean;
  /** A self-update is draining: no new card starts. */
  updating: boolean;
  /** The project's eat; `hungry` is whether it may take slots now (eating, Always Feasting, a probe). */
  eat: { state: EatState; reason: string | null; hungry: boolean };
  /** The window Feast plans around. */
  window: { label: string; usedPct: number | null; resetsAt: string | null };
}

/**
 * Why a project has Ready cards and runs none, in the order the tick holds them: offline, a self-update, the AI quota
 * window, then an eat that is not on. Null while a card is in progress, a fang runs, or no card is Ready.
 */
export function idleReason(i: IdleInput): IdleReason | null {
  if (i.running || i.cards.includes("in_progress") || !i.cards.includes("ready")) return null;
  if (i.offline) {
    return {
      kind: "offline",
      label: "Offline",
      detail: "boros cannot reach the internet: nothing new starts until the connection is back.",
    };
  }
  if (i.updating) {
    return {
      kind: "update",
      label: "Updating boros",
      detail: "A self-update is draining: new cards start again after the restart.",
    };
  }
  if (i.eat.state === "paused" && i.eat.reason === "usage") {
    const used = i.window.usedPct === null ? "" : ` (${Math.round(i.window.usedPct)}% used)`;
    const reset = i.window.resetsAt ? `it resets at ${i.window.resetsAt}` : "its reset time is not known yet";
    return {
      kind: "quota",
      label: "AI quota used up",
      detail: `The ${i.window.label} AI quota window is used up${used}; ${reset}.`,
    };
  }
  if (!i.eat.hungry) {
    return {
      kind: "eat_stopped",
      label: "Eat stopped",
      detail: "The project's eat is not on: say eat to start its Ready cards.",
    };
  }
  return null;
}
