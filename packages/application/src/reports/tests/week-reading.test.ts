import { NO_USAGE } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { WeekReadingSchema } from "../../readings/week-reading.ts";
import { lookAt } from "../../testing/stored.ts";
import { LookSchema, listWeekReadingsOfLooks } from "../look.ts";

const READ = {
  kind: "read",
  since: 1,
  until: 2,
  streams: 1,
  wentWorst: [{ stream: "books", timesTheMiddle: 1.5, personActs: 0 }],
  wentWell: [],
  findings: [],
  unexplained: [],
  trends: [],
};

describe("a weekly reading as it is kept", () => {
  it.each([0, 1.5])("holds a whole number of streams, one at least, and not %s", (streams) => {
    expect(WeekReadingSchema.safeParse(READ).success).toBe(true);
    expect(WeekReadingSchema.safeParse({ ...READ, streams }).success).toBe(false);
  });

  it.each([-1, 0.5])(
    "holds of a stream how often a person acted, a whole number that is not %s",
    (personActs) => {
      const opened = { stream: "books", timesTheMiddle: 1.5, personActs };
      expect(WeekReadingSchema.safeParse({ ...READ, wentWorst: [opened] }).success).toBe(false);
    },
  );

  it.each(["read", "quiet"])(
    "that is %s is read back with each way in which a check may have ended",
    (kind) => {
      const each = [
        { kind: "passed", name: "a" },
        { kind: "refused", name: "b" },
        { kind: "did_not_run", name: "c", why: "no_machine" },
        { kind: "did_not_run", name: "d", why: "cancelled" },
        { kind: "not_ended", name: "e" },
        { kind: "not_found", name: "f" },
      ];
      const week = kind === "read" ? READ : { kind, since: 1, until: 2 };
      for (const checks of [
        { kind: "told", each },
        { kind: "not_told", why: "Away." },
      ]) {
        expect(WeekReadingSchema.parse({ ...week, checks })).toEqual({ ...week, checks });
      }
    },
  );

  it("is left out of its look when a newer boros wrote it in a form of its own, and the look stays", () => {
    const look = lookAt("propose-week-2-1", 3, NO_USAGE);
    const newer = LookSchema.parse({ ...look, week: { ...READ, kind: "told_in_song" } });
    expect(newer).toEqual({ ...look, week: undefined });
    expect(listWeekReadingsOfLooks([newer, LookSchema.parse({ ...look, week: READ })])).toEqual([READ]);
  });
});
