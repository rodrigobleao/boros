import {
  type EventName,
  type NotificationLevel,
  type Period,
  type ScheduleRule,
  type Settings,
  type SignalSeverity,
  WEEKDAYS,
  type Weekday,
} from "@boros/shared";

function minutes(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
}

function weekdayOf(date: Date): Weekday {
  // JS: 0 = Sunday
  return WEEKDAYS[(date.getDay() + 6) % 7] as Weekday;
}

function previous(day: Weekday): Weekday {
  return WEEKDAYS[(WEEKDAYS.indexOf(day) + 6) % 7] as Weekday;
}

/**
 * Which notification period a local time falls in. First matching rule wins; a rule whose `to` is
 * earlier than its `from` crosses midnight, and its early-morning part belongs to the previous day's rule.
 */
export function periodAt(date: Date, rules: ScheduleRule[], fallback: Period): Period {
  const day = weekdayOf(date);
  const t = date.getHours() * 60 + date.getMinutes();
  for (const r of rules) {
    const from = minutes(r.from);
    const to = minutes(r.to);
    if (from <= to) {
      if (r.days.includes(day) && t >= from && t < to) return r.period;
    } else {
      if (r.days.includes(day) && t >= from) return r.period;
      if (r.days.includes(previous(day)) && t < to) return r.period;
    }
  }
  return fallback;
}

export interface Routing {
  period: Period;
  level: NotificationLevel;
  push: boolean;
}

/** passive never pushes, active pushes in the work and awake periods, time_sensitive in every period (ADR 0026). */
export function pushes(level: NotificationLevel, period: Period): boolean {
  if (level === "time_sensitive") return true;
  return level === "active" && period !== "sleep";
}

/**
 * Route one notification. `level` overrides the event's configured level for this notification alone (incident
 * notifications take theirs from the incident's severity: `incidentLevel`).
 */
export function route(
  event: EventName,
  at: Date,
  n: Settings["notifications"],
  level: NotificationLevel = n.events[event],
): Routing {
  const period = periodAt(at, n.schedule, n.defaultPeriod);
  return { period, level, push: pushes(level, period) };
}

/**
 * How loud an incident's notification is (HEART-183, ADR 0096): a critical incident holds work, so it pushes in every
 * period; any other is passive: recorded in the inbox, never pushed.
 */
export function incidentLevel(severity: SignalSeverity): NotificationLevel {
  return severity === "critical" ? "time_sensitive" : "passive";
}

/**
 * Whether an incident's notification goes in the project's digest (boros#1237): one that never pushes does, so the
 * user still reads it; a critical one was pushed already and is not told a second time.
 */
export function incidentInDigest(severity: SignalSeverity): boolean {
  return incidentLevel(severity) === "passive";
}
