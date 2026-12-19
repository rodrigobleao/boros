import { z } from "zod";
import { AnalysisReport } from "./analysis";

// analysis.ts reaches protocol.ts, which reaches this file: only lazy uses of it, so any import order loads.
// The slug is repeated from AnalysisType for the same reason.
const TypeSlug = z.string().regex(/^[a-z][a-z0-9-]*$/, "a lower-case slug such as backlog");

/**
 * The backlog review API (HEART-83): a review is an analysis session about one project, its report shown in the
 * project's chat. Nothing in it changes anything until the user applies findings.
 */

/** `POST /api/projects/:slug/reviews`: which analysis to run; the backlog's when absent. */
export const StartReviewRequest = z.strictObject({ type: TypeSlug.default("backlog") });
export type StartReviewRequest = z.infer<typeof StartReviewRequest>;

/**
 * `POST /api/chats/:id/review/apply` and `/skip`: the findings, by their position in the report (from 0), the
 * request acts on. Apply runs their proposals through the audited actions; skip marks them as not wanted.
 */
export const ReviewFindingsRequest = z.strictObject({
  findings: z.array(z.number().int().min(0)).min(1),
});
export type ReviewFindingsRequest = z.infer<typeof ReviewFindingsRequest>;

/** A review as `ChatMessage.review`, `GET /api/projects/:slug/reviews/last` and `review.updated` carry it. */
export const ReviewState = z.object({
  type: TypeSlug,
  report: z.lazy(() => AnalysisReport),
  /** Positions of findings whose proposals were applied. */
  applied: z.array(z.number().int().min(0)).default([]),
  /** Positions of findings the user skipped. */
  skipped: z.array(z.number().int().min(0)).default([]),
  at: z.string(),
});
export type ReviewState = z.infer<typeof ReviewState>;
