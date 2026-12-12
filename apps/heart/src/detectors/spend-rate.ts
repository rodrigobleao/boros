import type { Detector, DetectorInput, Settings, Signal } from "@boros/shared";

type Limits = Settings["spend"]["alarm"];

/** What one role of sessions that are not fangs spent, from `since` to now. */
export interface RoleSpend {
  role: string;
  usd: number;
  sessions: number;
  /** The cards its sessions worked for, most spent first. */
  cards: string[];
  /** The projects its sessions belong to. */
  projects: string[];
}

/** What the spend-rate detector reads: spend of sessions that are not fangs only. */
export interface SpendReading {
  /**
   * Points the session (5-hour) window rose since `windowSince` because of sessions that are not fangs: the rise
   * times their share of the cost spent meanwhile. Null when no reading of the window tells.
   */
  windowPoints: number | null;
  /** The session window's use now, in percent, for the facts; null when unknown. */
  windowPct: number | null;
  /** Spend by role since `roleSince`, most first. */
  roles: RoleSpend[];
  /**
   * Cards under way now (FIX-255): each one's reviews, verifications and judge answers are normal traffic, so a
   * role's hourly limit is `roleUsdPerHour` for each of them (at least one).
   */
  cardsUnderWay: number;
}

/** What the alarm tells and acts on when it fires. */
export interface SpendAlarmFacts {
  at: string;
  /** Why it fired, in words. */
  reasons: string[];
  windowPoints: number | null;
  windowPct: number | null;
  minutes: number;
  /** The roles that spent the most in the last hour (at most three). */
  top: RoleSpend[];
  /** Cards under way when it fired. */
  cardsUnderWay: number;
}

export interface SpendRateDeps {
  limits: () => Limits;
  /** Spend of sessions that are not fangs: the window's rise since `windowSince`, roles' spend since `roleSince`. */
  read: (now: Date, since: { windowSince: Date; roleSince: Date }) => SpendReading;
  /** Whether the alarm's pause holds now (it lifts by itself here when due). */
  paused: () => boolean;
  /** The alarm fires: pause new sessions that are not fangs, notify and wake the head. */
  fire: (facts: SpendAlarmFacts) => void;
  /**
   * Spend keeps rising while the pause holds (FIX-255): what was spent since the alarm is over the limits again. The
   * pause then holds new card starts too. Called at most once per pause.
   */
  escalate?: (facts: SpendAlarmFacts) => void;
  /** The latest reading, for the status and the inspector. */
  noted?: (reading: SpendReading, now: Date) => void;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/**
 * The spend-rate alarm (HEART-168): sessions that are not fangs raising the session window more than `windowPct`
 * points within `minutes`, or one of their roles spending more than `roleUsdPerHour` in an hour. The window's level
 * alone never fires it: only its rise does. The role limit is per card under way (FIX-255), so a role's spend scales
 * with the cards it serves. It fires once per episode: while its pause holds it does not fire again, and once the
 * pause lifts it only counts spend from then on, so the spend that fired it never fires it twice. While the pause
 * holds, spend since the alarm that is over the limits again escalates it once (`escalate`).
 */
export function spendRateDetector<I extends DetectorInput>(d: SpendRateDeps): Detector<I> {
  /** Spend before this instant was already told (an alarm, or its pause). */
  let floor = Number.NEGATIVE_INFINITY;
  let wasPaused = false;
  /** Whether this pause was escalated already. */
  let escalated = false;
  const reasonsOf = (reading: SpendReading, l: Limits): string[] => {
    const reasons: string[] = [];
    if (reading.windowPoints !== null && reading.windowPoints > l.windowPct)
      reasons.push(
        `sessions that are not fangs raised the session window ${round(reading.windowPoints)} points within ${l.minutes} minutes (limit ${l.windowPct})`,
      );
    const cards = Math.max(1, reading.cardsUnderWay);
    const limit = l.roleUsdPerHour * cards;
    const why =
      cards > 1
        ? `limit $${round(limit)}: $${l.roleUsdPerHour} for each of ${cards} cards under way`
        : `limit $${l.roleUsdPerHour}`;
    for (const r of reading.roles)
      if (r.usd > limit) reasons.push(`role ${r.role} spent $${round(r.usd)} in the last hour (${why})`);
    return reasons;
  };
  const readAt = (now: Date, l: Limits): SpendReading => {
    const t = now.getTime();
    return d.read(now, {
      windowSince: new Date(Math.max(t - l.minutes * MINUTE, floor)),
      roleSince: new Date(Math.max(t - HOUR, floor)),
    });
  };
  return {
    name: "spend-rate",
    detect: (input) => {
      const l = d.limits();
      const now = input.now;
      const paused = d.paused();
      // The pause just lifted: what was spent until now was already told.
      if (wasPaused && !paused) floor = now.getTime();
      if (!paused) escalated = false;
      wasPaused = paused;
      const reading = readAt(now, l);
      d.noted?.(reading, now);
      const reasons = reasonsOf(reading, l);
      if (reasons.length === 0) return [];
      const facts: SpendAlarmFacts = {
        at: now.toISOString(),
        reasons,
        windowPoints: reading.windowPoints,
        windowPct: reading.windowPct,
        minutes: l.minutes,
        top: reading.roles.slice(0, 3),
        cardsUnderWay: reading.cardsUnderWay,
      };
      if (!paused) {
        d.fire(facts);
        floor = now.getTime();
        escalated = false;
        wasPaused = d.paused();
      } else if (!escalated) {
        // Counted from the alarm on (the floor): spend kept rising through the pause.
        escalated = true;
        d.escalate?.(facts);
      }
      const signal: Signal<I> = {
        detector: "spend-rate",
        key: "spend",
        project: "",
        card: null,
        severity: "critical",
        summary: `spend of sessions that are not fangs climbs too fast: ${reasons.join("; ")}`,
        evidence: {
          events: [],
          facts: {
            windowPoints: reading.windowPoints === null ? null : round(reading.windowPoints),
            topRole: reading.roles[0]?.role ?? null,
            topRoleUsd: reading.roles[0] ? round(reading.roles[0].usd) : null,
          },
        },
        quiet: (later) => reasonsOf(readAt(later.now, d.limits()), d.limits()).length === 0,
      };
      return [signal];
    },
  };
}

function round(n: number): number {
  return Math.round(n * 10) / 10;
}
