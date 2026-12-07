import type { CardStatus, ProjectStatus, SessionInfo } from "@boros/shared";

export interface ProjectSignals {
  cards: readonly CardStatus[];
  sessions: readonly Pick<SessionInfo, "kind" | "state">[];
}

/** Card states in which a fang waits for the user: an answer, or the approval to merge. */
const WAITING: readonly CardStatus[] = ["needs_decision", "awaiting_approval"];

/**
 * A project's most urgent state. An idle fang session says nothing by itself (it is also idle while its card is
 * reviewed or merged): only its card's state says whether the user is needed.
 */
export function projectStatus({ cards, sessions }: ProjectSignals): ProjectStatus {
  if (cards.some((c) => WAITING.includes(c))) return "needs_you";
  if (cards.includes("blocked")) return "blocked";
  if (sessions.some((s) => s.kind === "fang" && s.state === "running")) return "running";
  return "idle";
}
