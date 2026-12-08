import type { CardStatus } from "@boros/shared";

/** The text colour of each card state, from the scheme's status roles (src/themes). */
export const STATUS_TEXT: Record<CardStatus, string> = {
  backlog: "text-status-idle",
  ready: "text-status-ready",
  in_progress: "text-status-running",
  review: "text-status-review",
  needs_decision: "text-status-attention",
  awaiting_approval: "text-status-attention",
  merging: "text-status-review",
  blocked: "text-status-blocked",
  done: "text-status-done",
  cancelled: "text-status-idle",
};

/** The dot shown before each card state. */
export const STATUS_DOT: Record<CardStatus, string> = {
  backlog: "bg-status-idle",
  ready: "bg-status-ready",
  in_progress: "bg-status-running",
  review: "bg-status-review",
  needs_decision: "bg-status-attention",
  awaiting_approval: "bg-status-attention",
  merging: "bg-status-review",
  blocked: "bg-status-blocked",
  done: "bg-status-done",
  cancelled: "bg-status-idle",
};

/**
 * What an agent in the sidebar is doing. An idle agent is not a request for the user: a fang is idle while its
 * card is reviewed, waits for CI or merges. Only its card's state says whether the user is needed. While its card
 * is in review, a fang is either fixing the review's findings (it runs), waiting for a reviewer that is running,
 * or waiting for checks and the merge (no reviewer runs).
 */
export function agentState(
  session: { kind: string; state: string },
  card: CardStatus | undefined,
  reviewerRunning = false,
): { label: string; className: string } {
  if (session.state === "basked") return { label: "basking", className: "text-status-idle" };
  if (session.kind === "chew") return { label: "reviewing", className: "text-status-review" };
  if (session.kind === "rescue")
    return session.state === "waiting_user"
      ? { label: "your turn", className: "text-status-attention" }
      : { label: "rescue", className: "text-status-blocked" };
  if (card === "needs_decision") return { label: "needs you", className: "text-status-attention" };
  if (card === "awaiting_approval") return { label: "needs approval", className: "text-status-attention" };
  if (card === "merging") return { label: "merging", className: "text-status-review" };
  if (card === "review") {
    if (session.state === "running") return { label: "fixing review", className: "text-status-running" };
    return reviewerRunning
      ? { label: "being reviewed", className: "text-status-review" }
      : { label: "checks and merge", className: "text-status-review" };
  }
  if (card === "blocked") return { label: "blocked", className: "text-status-blocked" };
  return { label: "working", className: "text-status-running" };
}
