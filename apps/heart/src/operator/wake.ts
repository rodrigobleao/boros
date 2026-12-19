import type { Incident, IncidentState } from "@boros/shared";
import { HEART_PROBLEM_DETECTOR } from "../heart/incidents";
import { RELEASE_LAG_DETECTOR } from "../heart/release-lag";
import { CULPRIT_DETECTOR } from "../update/culprit";

/**
 * A mechanical incident type's remedy (HEART-130): what the heart's own code does about it, with no agent. The
 * producer that raises the problem already runs it, so the wake-up only starts no session.
 */
export interface MechanicalRemedy {
  /** What the code does about the problem, as the digest says it. */
  how: string;
}

/**
 * Incident types whose remedy is code (ADR 0043: a failure with a known remedy needs no judgement). Their producers
 * already act on the problem as they raise it: the breaker holds the failing area and tries one card, a heart problem
 * files its FIX card, the stall watch nudges, kills and resumes, the spend alarm pauses, the release lag updates and the
 * culprit service hands the broken release's card back. Every other type wakes the operator with its runbook.
 */
export const MECHANICAL_REMEDIES: Readonly<Record<string, MechanicalRemedy>> = {
  breakers: {
    how: "The circuit breaker holds the cards that can touch the failing area and lets one card try when it half-opens.",
  },
  [HEART_PROBLEM_DETECTOR]: {
    how: "The heart's problem files one FIX card on the incident's own issue, and its quiet check resolves it.",
  },
  stalls: { how: "The stall watch nudges the card, then kills and resumes its run, then escalates it." },
  "spend-rate": { how: "The spend alarm pauses new work until the spend rate is back under its limit." },
  [RELEASE_LAG_DETECTOR]: {
    how: "The updater moves the heart to the newest release at its next quiet moment.",
  },
  [CULPRIT_DETECTOR]: {
    how: "The culprit service hands the card that broke the release back, and the rollback keeps the old release.",
  },
};

/** Whether an incident type's remedy is code, so it never wakes the operator. */
export function isMechanical(detector: string): boolean {
  return Object.hasOwn(MECHANICAL_REMEDIES, detector);
}

/** What the heart does with an incident change (HEART-130). */
export type WakeDecision =
  | { kind: "remedy"; remedy: MechanicalRemedy }
  | { kind: "operator" }
  | { kind: "none"; why: string };

/** What the wake-up needs to know besides the incident itself. */
export interface WakeContext {
  /** `incidents.operator.enabled`. */
  enabled: boolean;
  /** Why the kill switch or an open circuit breaker covers the incident's project; null when nothing does. */
  hold: string | null;
  /** Whether this incident already woke the operator or had its remedy applied (an event delivered again). */
  handled: boolean;
  /** Whether an operator run of the incident's project is in progress: one at a time per project (ADR 0043). */
  busy: boolean;
}

/**
 * The wake-up rule: only an incident's opening acts, once. A mechanical type applies its remedy in code. Any other type
 * wakes one operator session, unless the operator is off, the kill switch or an open breaker covers its project, or an
 * operator run of that project is already in progress (the wake-ups' rate limit per project, ADR 0043).
 */
export function wakeDecision(
  change: { from: IncidentState | null },
  incident: Pick<Incident, "detector" | "state">,
  ctx: WakeContext,
): WakeDecision {
  if (change.from !== null) return { kind: "none", why: "not an opening" };
  if (ctx.handled) return { kind: "none", why: "already handled" };
  if (incident.state === "resolved") return { kind: "none", why: "already resolved" };
  const remedy = MECHANICAL_REMEDIES[incident.detector];
  if (remedy) return { kind: "remedy", remedy };
  if (!ctx.enabled) return { kind: "none", why: "the operator is off (incidents.operator.enabled)" };
  if (ctx.hold) return { kind: "none", why: ctx.hold };
  if (ctx.busy) return { kind: "none", why: "an operator run of its project is in progress" };
  return { kind: "operator" };
}
