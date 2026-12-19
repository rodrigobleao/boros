import { z } from "zod";

/** Vocabularies settings sections share (risks, tiers, runtimes, roles, periods, events). */

export const RISK_LEVELS = ["low", "medium", "high"] as const;
export const Risk = z.enum(RISK_LEVELS);
export type Risk = z.infer<typeof Risk>;

/**
 * How loud an event is (ADR 0026): `passive` never pushes (the notification center and the digest only), `active`
 * pushes in the work and awake periods, `time_sensitive` pushes in every period.
 */
export const NOTIFICATION_LEVELS = ["passive", "active", "time_sensitive"] as const;
export const NotificationLevel = z.enum(NOTIFICATION_LEVELS);
export type NotificationLevel = z.infer<typeof NotificationLevel>;

export const TIERS = ["reasoning", "standard", "fast"] as const;
export const Tier = z.enum(TIERS);
export type Tier = z.infer<typeof Tier>;

/** `acp`: any agent that speaks the Agent Client Protocol over stdio (OpenCode: `opencode acp`). */
export const RUNTIMES = ["claude", "codex", "fake", "acp"] as const;
export const RuntimeId = z.enum(RUNTIMES);
export type RuntimeId = z.infer<typeof RuntimeId>;

/** How hard the model thinks before it answers, from cheapest to deepest. */
export const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export const Effort = z.enum(EFFORTS);
export type Effort = z.infer<typeof Effort>;

/** Runtimes whose adapter passes an effort level to the model; the others ignore a role's effort. */
export const EFFORT_RUNTIMES: readonly RuntimeId[] = ["claude", "codex", "fake"];

export function supportsEffort(runtime: RuntimeId): boolean {
  return EFFORT_RUNTIMES.includes(runtime);
}

/**
 * `judge` answers fangs' and autonomous interviews' questions instead of the user (brain/protocols/judge.md).
 * `rescue` takes one third round, by a stronger AI, when the review kept requesting changes (HEART-112).
 * `scope` narrows a card's folder write scope to the files it needs, from their first lines (FIX-234): a cheap model.
 * `operator` handles an incident (HEART-130, ADR 0087): woken by it, it acts with the head's tools and reports.
 */
export const ROLES = [
  "head",
  "interview",
  "planning",
  "fang",
  "chew",
  "handoff",
  "mechanical",
  "judge",
  "rescue",
  "scope",
  "operator",
] as const;
export const Role = z.enum(ROLES);
export type Role = z.infer<typeof Role>;

export const PERIODS = ["work", "awake", "sleep"] as const;
export const Period = z.enum(PERIODS);
export type Period = z.infer<typeof Period>;

export const WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
export const Weekday = z.enum(WEEKDAYS);
export type Weekday = z.infer<typeof Weekday>;

export const EVENTS = [
  "head.question",
  "card.needs_decision",
  "card.research_request",
  "card.high_risk_approval",
  /** A fang waits for the user on the last, irreversible step of a one-way door. */
  "card.one_way_door",
  "card.blocked",
  "card.started",
  "card.pr_opened",
  "card.review_changes",
  "card.finished",
  "card.budget_alert",
  "card.handoff",
  "eat.started",
  "eat.paused",
  "eat.resumed",
  "eat.finished",
  /** A `lick all` ended: its run summary is ready (UI-35). */
  "lick.finished",
  "feasting.started",
  "feasting.finished",
  "usage.50",
  "usage.75",
  "usage.90",
  /**
   * Retired: nothing sends it since the weekly reserve left UsageTracker (boros#1202, ADR 0090). It stays listed so
   * settings files that still set its level under notifications.events load, and so NOTIFICATION_KIND_OF and the
   * defaults keep their key.
   */
  "usage.weekly_reserve",
  /** A runtime's quota window reset (on time or early): work paused for it resumes. */
  "usage.reset",
  "version.ready_to_shed",
  "brain.update_available",
  "heart.problem",
  /** The machine or the network failed (a full disk, no memory, a dropped connection): not a bug of boros. */
  "machine.problem",
  /** Free disk fell under scheduler.minFreeDiskGb: no new card starts until it has room again. */
  "disk.low",
  /** The janitor deleted boros's oldest leftovers because its disk footprint went over the budget. */
  "disk.cleaned",
  /** A repository's default branch is red: no new card starts on it until it is green again (FIX-110). */
  "main.red",
  /** A project's daily digest (ADR 0026). */
  "digest.ready",
  /** A project's circuit breaker opened: no new card of it starts until the cool-down ends (HEART-36). */
  "breaker.opened",
] as const;
export const EventName = z.enum(EVENTS);
export type EventName = z.infer<typeof EventName>;
