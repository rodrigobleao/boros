import type { CardStatus } from "@boros/shared";

/** The text colour of each card state, from the scheme's status roles (src/themes). */
export const STATUS_TEXT: Record<CardStatus, string> = {
  ready: "text-status-ready",
  in_progress: "text-status-running",
  review: "text-status-review",
  needs_decision: "text-status-attention",
  awaiting_approval: "text-status-attention",
  blocked: "text-status-blocked",
  done: "text-status-done",
  cancelled: "text-status-idle",
};

/** The dot shown before each card state. */
export const STATUS_DOT: Record<CardStatus, string> = {
  ready: "bg-status-ready",
  in_progress: "bg-status-running",
  review: "bg-status-review",
  needs_decision: "bg-status-attention",
  awaiting_approval: "bg-status-attention",
  blocked: "bg-status-blocked",
  done: "bg-status-done",
  cancelled: "bg-status-idle",
};
