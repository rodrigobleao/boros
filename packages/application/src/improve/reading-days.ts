import { type Instant, InstantSchema, MINUTES_PER_HOUR, MS_PER_DAY, MS_PER_MINUTE } from "@boros/kernel";
import type { Improve } from "../project/improve.ts";
import type { Reading } from "../reports/reading.ts";
import type { Days } from "../reports/signal.ts";

export const MOST_DAYS_READ = 7;

const OFFSET_FROM_UTC = /GMT([+-])(\d{2}):(\d{2})/g;

type HourOfReading = Pick<Improve, "at" | "zone">;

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

export function findLastHourOfReading(now: Instant, hour: HourOfReading): Instant {
  const today = Math.floor((now + readOffsetOfZone(hour.zone, now)) / MS_PER_DAY);
  for (let day = today; ; day -= 1) {
    const came = findFirstTimeHourCame(day, hour);
    if (came !== undefined && came <= now) return InstantSchema.parse(came);
  }
}

export function findDaysToRead(readings: readonly Reading[], until: Instant): Days | undefined {
  if (readings.length === 0) return { since: InstantSchema.parse(until - MS_PER_DAY), until };
  const lastUntil = Math.max(...readings.map((reading) => reading.until));
  if (lastUntil >= until) return undefined;
  return { since: InstantSchema.parse(Math.max(lastUntil, until - MOST_DAYS_READ * MS_PER_DAY)), until };
}
