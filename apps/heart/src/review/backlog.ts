import type { SessionInfo } from "@boros/shared";
import type { Heart } from "../heart";

/**
 * The backlog review (HEART-83, HEART-33): the analysis of type `backlog` and the nightly grooming are one
 * implementation with one checklist, `brain/analyses/backlog.md`, so a change to what is checked changes both. What
 * differs is who asks: the user (or the head) starts the analysis in a chat they read; the operator's schedule starts
 * it in an autonomous chat, whose proposals apply at once and are audited with undo (ADR 0026, ADR 0087). Nightly
 * grooming is its own operator-runbook session (`loops/grooming.ts`) that follows the same checklist.
 * See `brain/protocols/backlog-review.md`.
 */

/** The analysis type, and so the checklist file `brain/analyses/<type>.md`, both ways of reviewing the backlog use. */
export const BACKLOG_REVIEW_TYPE = "backlog";

/** Review the backlog of a project now, applying the report's proposals as soon as it is accepted. */
export function reviewBacklog(h: Heart, project: string): SessionInfo {
  return h.startAnalysis(project, BACKLOG_REVIEW_TYPE, "autonomous");
}
