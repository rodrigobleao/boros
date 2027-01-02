import { InstantSchema, MS_PER_DAY } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { DayOfWeek } from "../../project/improve.ts";
import type { Reading } from "../../readings/reading.ts";
import { findDaysToRead, findLastHourOfReading, MOST_DAYS_READ } from "../reading-days.ts";

const instant = (written: string) => InstantSchema.parse(Date.parse(written));
const lastHour = (now: string, hourOfDay: string, zone: string) =>
  new Date(findLastHourOfReading(instant(now), { at: hourOfDay, zone })).toISOString();

const UTC = "UTC";
const SAO_PAULO = "America/Sao_Paulo";
const KOLKATA = "Asia/Kolkata";
const NEW_YORK = "America/New_York";
const ST_JOHNS = "America/St_Johns";
const MOSCOW = "Europe/Moscow";

describe("the last time that a clock said the hour of the reading", () => {
  it.each([
    ["the minute before it", "2026-12-27T06:59:00Z", "2026-12-26T07:00:00.000Z"],
    ["the last millisecond before it", "2026-12-27T06:59:59.999Z", "2026-12-26T07:00:00.000Z"],
    ["the hour itself", "2026-12-27T07:00:00Z", "2026-12-27T07:00:00.000Z"],
    ["later that day", "2026-12-27T23:59:59.999Z", "2026-12-27T07:00:00.000Z"],
    ["the first instant of the day after", "2026-12-28T00:00:00Z", "2026-12-27T07:00:00.000Z"],
  ])("is of that day from the hour on: %s", (_when, now, came) => {
    expect(lastHour(now, "07:00", UTC)).toBe(came);
  });

  it.each([
    ["behind UTC, before the hour", SAO_PAULO, "2026-12-27T09:59:00Z", "2026-12-26T10:00:00.000Z"],
    ["behind UTC, at the hour", SAO_PAULO, "2026-12-27T10:00:00Z", "2026-12-27T10:00:00.000Z"],
    ["behind UTC, whose day began later", SAO_PAULO, "2026-12-28T02:59:00Z", "2026-12-27T10:00:00.000Z"],
    ["ahead of UTC, before the hour", KOLKATA, "2026-12-27T01:29:00Z", "2026-12-26T01:30:00.000Z"],
    ["ahead of UTC, at the hour", KOLKATA, "2026-12-27T01:30:00Z", "2026-12-27T01:30:00.000Z"],
    ["ahead of UTC, whose day began earlier", KOLKATA, "2026-12-26T18:30:00Z", "2026-12-26T01:30:00.000Z"],
    ["behind UTC by a part of an hour", ST_JOHNS, "2026-12-27T12:00:00Z", "2026-12-27T10:30:00.000Z"],
  ])("is by the clock of the zone: one %s", (_which, zone, now, came) => {
    expect(lastHour(now, "07:00", zone)).toBe(came);
  });

  it("is of the day that the zone had then, where the clock was further ahead of UTC than it is now", () => {
    expect(lastHour("2012-06-30T20:00:00Z", "00:00", MOSCOW)).toBe("2012-06-30T20:00:00.000Z");
  });

  it("holds the minutes of the hour", () => {
    expect(lastHour("2026-12-27T23:44:00Z", "23:45", UTC)).toBe("2026-12-26T23:45:00.000Z");
    expect(lastHour("2026-12-27T23:45:00Z", "23:45", UTC)).toBe("2026-12-27T23:45:00.000Z");
  });

  it.each([
    ["forward, before the change", "2026-03-08T06:00:00Z", "00:30", "2026-03-08T05:30:00.000Z"],
    ["forward, across the change", "2026-03-08T20:00:00Z", "00:30", "2026-03-08T05:30:00.000Z"],
    ["forward, after the change", "2026-03-08T20:00:00Z", "07:00", "2026-03-08T11:00:00.000Z"],
    ["forward, from the day before", "2026-03-08T10:59:00Z", "07:00", "2026-03-07T12:00:00.000Z"],
    ["back, across the change", "2026-11-01T20:00:00Z", "00:30", "2026-11-01T04:30:00.000Z"],
    ["back, after the change", "2026-11-01T20:00:00Z", "07:00", "2026-11-01T12:00:00.000Z"],
    ["back, from the day before", "2026-11-01T11:59:00Z", "07:00", "2026-10-31T11:00:00.000Z"],
  ])("is right on the day that the clock changes: %s", (_which, now, hourOfDay, came) => {
    expect(lastHour(now, hourOfDay, NEW_YORK)).toBe(came);
  });

  it("is of the day before when the clock goes forward over the hour and never says it", () => {
    expect(lastHour("2026-03-08T20:00:00Z", "02:30", NEW_YORK)).toBe("2026-03-07T07:30:00.000Z");
    expect(lastHour("2026-03-09T06:30:00Z", "02:30", NEW_YORK)).toBe("2026-03-09T06:30:00.000Z");
  });

  it("is the first of the two when the clock goes back and says the hour twice", () => {
    const first = "2026-11-01T05:30:00.000Z";
    for (const now of [first, "2026-11-01T06:29:00Z", "2026-11-01T06:30:00Z", "2026-11-01T23:00:00Z"]) {
      expect(lastHour(now, "01:30", NEW_YORK)).toBe(first);
    }
  });
});

describe("the last time that a clock said the hour on a day of the week", () => {
  const lastHourOn = (day: DayOfWeek, now: string, hourOfDay: string, zone: string) =>
    new Date(findLastHourOfReading(instant(now), { at: hourOfDay, zone, day })).toISOString();

  it.each<[DayOfWeek, string]>([
    ["sunday", "2026-12-27T07:00:00.000Z"],
    ["saturday", "2026-12-26T07:00:00.000Z"],
    ["friday", "2026-12-25T07:00:00.000Z"],
    ["thursday", "2026-12-24T07:00:00.000Z"],
    ["wednesday", "2026-12-23T07:00:00.000Z"],
    ["tuesday", "2026-12-22T07:00:00.000Z"],
    ["monday", "2026-12-21T07:00:00.000Z"],
  ])("is of the last %s", (day, came) => {
    expect(lastHourOn(day, "2026-12-28T06:59:59Z", "07:00", UTC)).toBe(came);
  });

  it("is of that day by the clock of the zone, and of a week before until its hour", () => {
    expect(lastHourOn("monday", "2026-12-27T18:30:00Z", "00:00", KOLKATA)).toBe("2026-12-27T18:30:00.000Z");
    expect(lastHourOn("monday", "2026-12-27T18:29:00Z", "00:00", KOLKATA)).toBe("2026-12-20T18:30:00.000Z");
  });
});

describe("the days that a reading is of", () => {
  const UNTIL = instant("2026-12-27T07:00:00Z");
  const readUntil = (until: number): Reading => ({
    kind: "quiet",
    since: InstantSchema.parse(until - MS_PER_DAY),
    until: InstantSchema.parse(until),
    known: 0,
  });
  const daysAfter = (...untils: number[]) => findDaysToRead(untils.map(readUntil), UNTIL);

  it("are the one before its hour when there was no reading", () => {
    expect(daysAfter()).toEqual({ since: UNTIL - MS_PER_DAY, until: UNTIL });
  });

  it("are all since the last reading, whatever the order the readings were recorded in", () => {
    const [last, older] = [UNTIL - 3 * MS_PER_DAY, UNTIL - 4 * MS_PER_DAY];
    expect(daysAfter(older, last)).toEqual({ since: last, until: UNTIL });
    expect(daysAfter(last, older)).toEqual({ since: last, until: UNTIL });
    expect(daysAfter(UNTIL - 1)).toEqual({ since: UNTIL - 1, until: UNTIL });
  });

  it("are never more than the most days there may be", () => {
    const first = UNTIL - MOST_DAYS_READ * MS_PER_DAY;
    expect(MOST_DAYS_READ).toBe(7);
    expect(daysAfter(first + 1)).toEqual({ since: first + 1, until: UNTIL });
    expect(daysAfter(first)).toEqual({ since: first, until: UNTIL });
    expect(daysAfter(first - 1)).toEqual({ since: first, until: UNTIL });
  });

  it("are none when a reading was recorded of that hour or of a later one", () => {
    expect(daysAfter(UNTIL)).toBeUndefined();
    expect(daysAfter(UNTIL + 1, UNTIL - MS_PER_DAY)).toBeUndefined();
  });
});
