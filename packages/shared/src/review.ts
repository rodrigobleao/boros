import { z } from "zod";
import { AnalysisReport } from "./analysis";

// analysis.ts reaches protocol.ts, which reaches this file: only lazy uses of it, so any import order loads.
// The slug is repeated from AnalysisType for the same reason.
const TypeSlug = z.string().regex(/^[a-z][a-z0-9-]*$/, "a lower-case slug such as backlog");

/**
 * The backlog review API (HEART-83): a review is an analysis session about one project, its report shown in the
 * project's chat. The analysis changes nothing by itself; each proposal of its report is applied or skipped through
 * the states below (ADR 0111).
 */

/** `POST /api/projects/:slug/reviews`: which analysis to run; the backlog's when absent. */
export const StartReviewRequest = z.strictObject({ type: TypeSlug.default("backlog") });
export type StartReviewRequest = z.infer<typeof StartReviewRequest>;

/** `POST /api/chats/:id/review/apply` and `.../skip`: the findings (and optionally one proposal) and the report seen. */
export const ReviewFindingsRequest = z.strictObject({
  findings: z.array(z.number().int().min(0)).min(1).max(50),
  /** Apply only this proposal of the single finding named; absent, every proposal of the findings. */
  proposal: z.number().int().min(0).optional(),
  /** The report's `at` the user saw: a newer analysis replaced it when it differs, and the route answers 409. */
  at: z.string().optional(),
});
export type ReviewFindingsRequest = z.infer<typeof ReviewFindingsRequest>;

/** The states of one proposal of a report (ADR 0111). */
export const PROPOSAL_STATES = [
  "pending",
  "running",
  "waiting_confirmation",
  "applied",
  "failed",
  "skipped",
] as const;
export const ProposalState = z.enum(PROPOSAL_STATES);
export type ProposalState = z.infer<typeof ProposalState>;

/** The transitions ADR 0111 allows; every other one is refused. */
export const PROPOSAL_TRANSITIONS: Readonly<Record<ProposalState, readonly ProposalState[]>> = {
  pending: ["running", "skipped"],
  running: ["applied", "failed", "waiting_confirmation"],
  waiting_confirmation: ["running", "failed"],
  failed: ["running", "skipped"],
  applied: [],
  skipped: [],
};

export function canTransition(from: ProposalState, to: ProposalState): boolean {
  return PROPOSAL_TRANSITIONS[from].includes(to);
}

/** The state `to` when ADR 0111 allows it from `from`; throws otherwise. */
export function transition(from: ProposalState, to: ProposalState): ProposalState {
  if (!canTransition(from, to)) throw new Error(`a proposal cannot go from ${from} to ${to}`);
  return to;
}

/** What is known of one proposal besides pending: its state, why it failed, and the confirmation it waits for. */
export const ProposalStatus = z.object({
  state: ProposalState,
  reason: z.string().optional(),
  /** The queued action a `waiting_confirmation` proposal waits on. */
  pendingId: z.string().optional(),
  /** The batch of head actions a `running` proposal runs as: what a restarted heart reads its outcome from. */
  batch: z.string().optional(),
});
export type ProposalStatus = z.infer<typeof ProposalStatus>;

/** The key of a proposal in `ReviewState.proposals`: its finding and its position in it. */
export const proposalKey = (finding: number, proposal: number): string => `${finding}.${proposal}`;

/** A review as `ChatMessage.review`, `GET /api/projects/:slug/reviews/last` and `review.updated` carry it. */
export const ReviewState = z.object({
  type: TypeSlug,
  report: z.lazy(() => AnalysisReport),
  /** Positions of findings whose proposals were all applied. */
  applied: z.array(z.number().int().min(0)).default([]),
  /** Positions of findings left skipped: nothing else of them to do. */
  skipped: z.array(z.number().int().min(0)).default([]),
  /** Proposals that left `pending`, by `proposalKey`; a proposal absent here is pending (ADR 0111). */
  proposals: z.record(z.string(), ProposalStatus).optional(),
  /** The chat that holds it, set where the review travels on a message: the chat Apply and Skip are sent to. */
  chat: z.string().optional(),
  at: z.string(),
});
export type ReviewState = z.infer<typeof ReviewState>;
