import { type Instant, InstantSchema, MINUTES_PER_HOUR, MS_PER_DAY, MS_PER_MINUTE } from "@boros/kernel";
import { DAYS_OF_WEEK, type DayOfWeek, type Improve } from "../project/improve.ts";
import type { Days } from "../readings/signal.ts";

export const MOST_DAYS_READ = 7;

export type SpanOfReading = { readonly firstDays: number; readonly mostDays: number };

const SPAN_OF_DAILY_READING: SpanOfReading = { firstDays: 1, mostDays: MOST_DAYS_READ };

const DAY_OF_WEEK_OF_FIRST_INSTANT = DAYS_OF_WEEK.indexOf("thursday");

const OFFSET_FROM_UTC = /GMT([+-])(\d{2}):(\d{2})/g;

export type HourOfReading = Pick<Improve, "at" | "zone"> & { readonly day?: DayOfWeek };

function readOffsetOfZone(zone: string, instant: number): number {
  const format = new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "longOffset" });
  const [[, sign = "", hours = 0, minutes = 0] = []] = format.format(instant).matchAll(OFFSET_FROM_UTC);
  const offsetMinutes = Number(hours) * MINUTES_PER_HOUR + Number(minutes);
  return Number(`${sign}1`) * offsetMinutes * MS_PER_MINUTE;
}

function readTimeSinceMidnight(hourOfDay: string): number {
  const minutes = hourOfDay
    .split(":")
    .map(Number)
    .reduce((hours, rest) => hours * MINUTES_PER_HOUR + rest);
  return minutes * MS_PER_MINUTE;
}

function findFirstTimeHourCame(day: number, { at, zone }: HourOfReading): number | undefined {
  const saidByClock = day * MS_PER_DAY + readTimeSinceMidnight(at);
  // why: a clock that goes back says an hour twice, and the offset before the change gives the first of the two; held by "is the first of the two when the clock goes back and says the hour twice"
  const offsets = [saidByClock - MS_PER_DAY, saidByClock + MS_PER_DAY].map((instant) =>
    readOffsetOfZone(zone, instant),
  );
  return offsets
    .map((offset) => saidByClock - offset)
    .find((instant) => instant + readOffsetOfZone(zone, instant) === saidByClock);
}

function isDayOfReading(day: number, named: DayOfWeek | undefined): boolean {
  return (
    named === undefined || DAYS_OF_WEEK[(day + DAY_OF_WEEK_OF_FIRST_INSTANT) % DAYS_OF_WEEK.length] === named
  );
}

export function findLastHourOfReading(now: Instant, hour: HourOfReading): Instant {
  const today = Math.floor((now + readOffsetOfZone(hour.zone, now)) / MS_PER_DAY);
  for (let day = today; ; day -= 1) {
    const came = isDayOfReading(day, hour.day) ? findFirstTimeHourCame(day, hour) : undefined;
    if (came !== undefined && came <= now) return InstantSchema.parse(came);
  }
}

export function findDaysToRead(
  readings: readonly Pick<Days, "until">[],
  until: Instant,
  { firstDays, mostDays }: SpanOfReading = SPAN_OF_DAILY_READING,
): Days | undefined {
  if (readings.length === 0) return { since: InstantSchema.parse(until - firstDays * MS_PER_DAY), until };
  const lastUntil = Math.max(...readings.map((reading) => reading.until));
  if (lastUntil >= until) return undefined;
  return { since: InstantSchema.parse(Math.max(lastUntil, until - mostDays * MS_PER_DAY)), until };
}
