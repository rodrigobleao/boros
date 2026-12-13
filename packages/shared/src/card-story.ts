import { z } from "zod";
import { HistoryAttempt } from "./card-history";
import { TimelinePhase } from "./card-timeline";
import { CardStatus } from "./domain";

/** One move of the card's status, from the event log. */
export const StoryStatusChange = z.object({
  at: z.iso.datetime(),
  from: CardStatus.nullable(),
  to: CardStatus,
});
export type StoryStatusChange = z.infer<typeof StoryStatusChange>;

/** One stretch of the card's life, tagged with the attempt it belongs to. */
export const StoryPhase = TimelinePhase.extend({ attempt: z.number().int().positive() });
export type StoryPhase = z.infer<typeof StoryPhase>;

/** One stop of the card (card_stops) with how it turned out. */
export const StoryStop = z.object({
  cause: z.string(),
  /** The full reason, never truncated. */
  reason: z.string(),
  attempt: z.number().int().nonnegative(),
  stoppedAt: z.iso.datetime(),
  plan: z.enum(["retry", "digest", "unknown"]),
  dueAt: z.string().nullable(),
  planNote: z.string().nullable(),
  resumedAt: z.string().nullable(),
  /** How the stop ended: done, cancelled or blocked again; null while it is open. */
  ended: z.enum(["done", "cancelled", "blocked"]).nullable(),
  endedAt: z.string().nullable(),
  backfilled: z.boolean(),
});
export type StoryStop = z.infer<typeof StoryStop>;

/** One blocking review finding in full, across the rounds of its pull request. */
export const StoryFinding = z.object({
  pr: z.number().int(),
  id: z.number().int(),
  state: z.enum(["open", "resolved", "disputed"]),
  file: z.string().nullable(),
  line: z.string().nullable(),
  summary: z.string(),
  rule: z.string().nullable(),
  evidence: z.string().nullable(),
  /** Why it is disputed. */
  why: z.string().nullable(),
  openedRound: z.number().int(),
  updatedRound: z.number().int(),
});
export type StoryFinding = z.infer<typeof StoryFinding>;

/** How the card merged and what it needed on the way. */
export const StoryMerge = z.object({
  /** The pull request, when the event log names it. */
  pr: z.number().int().positive().nullable(),
  mergedAt: z.string(),
  conflict: z.boolean(),
  conflictFiles: z.array(z.string()),
  runs: z.number().int().nullable(),
  rebases: z.number().int().nullable(),
});
export type StoryMerge = z.infer<typeof StoryMerge>;

/** A card or sweep item filed from what this card's fang or review found. */
export const StoryFollowUp = z.object({
  kind: z.enum(["card", "sweep"]),
  /** The card id, or the sweep item's number. */
  ref: z.string().min(1),
  title: z.string().nullable(),
  status: z.string().nullable(),
});
export type StoryFollowUp = z.infer<typeof StoryFollowUp>;

/**
 * Everything about one card's life from one read model (ADR 0088): a projection of the event log kept by a consumer,
 * served by GET /api/cards/:project/:id/story.
 */
export const CardStory = z.object({
  project: z.string(),
  card: z.string().min(1),
  /** The newest event this story covers. */
  seq: z.number().int().nonnegative(),
  /** Newest first, as the card's history. */
  attempts: z.array(HistoryAttempt),
  /** Oldest first. */
  phases: z.array(StoryPhase),
  statusChanges: z.array(StoryStatusChange),
  stops: z.array(StoryStop),
  reviewFindings: z.array(StoryFinding),
  merge: StoryMerge.nullable(),
  followUps: z.array(StoryFollowUp),
});
export type CardStory = z.infer<typeof CardStory>;
