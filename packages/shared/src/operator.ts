import type { OperatorMode } from "./activity";

/**
 * How a closed incident's proposal compares with what ran (boros#1454): `hit` when every command the operator proposed
 * ran, `miss` when one did not (or, in acting mode, when its mitigation did not hold and the user was asked),
 * `no-proposal` when the operator proposed nothing.
 */
export const PROPOSAL_SCORES = ["hit", "miss", "no-proposal"] as const;
export type ProposalScore = (typeof PROPOSAL_SCORES)[number];

/** How many consecutive hits promote an incident type from shadow mode to acting (boros#1454). */
export const OPERATOR_PROMOTE_AFTER = 5;

/** How many scored proposals each incident type keeps, newest first. */
export const OPERATOR_PROPOSALS_KEPT = 10;

/** One incident's proposal, scored when the incident closed. */
export interface OperatorProposal {
  incident: number;
  /** The incident's project; "" for boros as a whole. */
  project: string;
  closedAt: string;
  /** The type's mode while the operator handled the incident. */
  mode: OperatorMode;
  /** The head commands the operator called (in shadow mode, recorded and never run). */
  proposed: string[];
  /** The head commands that ran in the incident's project while it was open. */
  ran: string[];
  score: ProposalScore;
}

/** The operator's record for one incident type (its detector). */
export interface OperatorTypeView {
  detector: string;
  mode: OperatorMode;
  hits: number;
  misses: number;
  /** Consecutive hits since the last miss or promotion. */
  streak: number;
  /** The latest scored proposals, newest first. */
  proposals: OperatorProposal[];
}

/** GET /api/operator. */
export interface OperatorView {
  /** Consecutive hits that promote a type to acting. */
  promoteAfter: number;
  /** Every incident type the operator has handled, by detector. */
  types: OperatorTypeView[];
}
