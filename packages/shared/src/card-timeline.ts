import { z } from "zod";
import { CardStatus } from "./domain";

/** Whether a phase is boros or an agent doing the card's work, or the card waiting for something. */
export const PHASE_KINDS = ["working", "waiting"] as const;
export const PhaseKind = z.enum(PHASE_KINDS);
export type PhaseKind = z.infer<typeof PhaseKind>;

/** Tokens one phase's model calls used. */
export const PhaseTokens = z.object({
  input: z.number().int().nonnegative(),
  output: z.number().int().nonnegative(),
  cacheRead: z.number().int().nonnegative(),
  cacheWrite: z.number().int().nonnegative(),
});
export type PhaseTokens = z.infer<typeof PhaseTokens>;

/**
 * One stretch of a card's life in a single status (ADR 0072: read from the event log, sessions and the usage ledger;
 * nothing of it is stored). Tokens and cost are summed from `llm_calls` when read.
 */
export const TimelinePhase = z.object({
  /** The status the card was in. */
  status: CardStatus,
  kind: PhaseKind,
  start: z.iso.datetime(),
  /** Null while the phase is open. */
  end: z.iso.datetime().nullable(),
  /** Milliseconds from start to end, or to the time of the reading while open. */
  durationMs: z.number().int().nonnegative(),
  runtime: z.string().min(1).nullable(),
  model: z.string().min(1).nullable(),
  /** The fang and chew sessions that worked in it. */
  sessions: z.array(z.string().min(1)),
  tokens: PhaseTokens,
  /** What the calls would cost at API prices; null when any call's cost is unknown. */
  costUsd: z.number().nonnegative().nullable(),
  /** True when the events do not tell this phase: it was rebuilt from sessions and calls, best effort. */
  backfilled: z.boolean(),
});
export type TimelinePhase = z.infer<typeof TimelinePhase>;

/** The phases of one attempt, in time order. */
export const TimelineAttempt = z.object({
  /** 1 for the card's first attempt. */
  attempt: z.number().int().positive(),
  start: z.iso.datetime(),
  end: z.iso.datetime().nullable(),
  durationMs: z.number().int().nonnegative(),
  phases: z.array(TimelinePhase).min(1),
});
export type TimelineAttempt = z.infer<typeof TimelineAttempt>;

export const TimelineTotals = z.object({
  durationMs: z.number().int().nonnegative(),
  workingMs: z.number().int().nonnegative(),
  waitingMs: z.number().int().nonnegative(),
  tokens: PhaseTokens,
  /** Null when any phase's cost is unknown. */
  costUsd: z.number().nonnegative().nullable(),
});
export type TimelineTotals = z.infer<typeof TimelineTotals>;

const startsInOrder = (all: { start: string }[]) =>
  all.every((x, i) => i === 0 || Date.parse(all[i - 1]?.start ?? "") <= Date.parse(x.start));

/** A card's timeline: its phases grouped by attempt, oldest first, with the card's totals. */
export const CardTimeline = z.object({
  project: z.string(),
  card: z.string().min(1),
  attempts: z
    .array(TimelineAttempt)
    .refine(startsInOrder, "attempts must be in time order")
    .refine(
      (all) => all.every((a) => startsInOrder(a.phases)),
      "phases must be in time order within an attempt",
    ),
  totals: TimelineTotals,
});
export type CardTimeline = z.infer<typeof CardTimeline>;
