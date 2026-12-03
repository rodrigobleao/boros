import {
  type EventName,
  type Period,
  type ScheduleRule,
  type Settings,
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
  push: boolean;
}

export function route(event: EventName, at: Date, n: Settings["notifications"]): Routing {
  const period = periodAt(at, n.schedule, n.defaultPeriod);
  const priority = n.events[event];
  return { period, push: (n.push[period] ?? []).includes(priority) };
}
