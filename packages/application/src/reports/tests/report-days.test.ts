import { describe, expect, it } from "vitest";
import { MAX_REPORT_DAYS, REPORT_DAYS_RULE, ReportDaysSchema } from "../report-days.ts";

describe("a number of days for a report or a summary", () => {
  it("says what one is in words a person reads", () => {
    expect(REPORT_DAYS_RULE).toBe("a number of days is a whole number from 1 to 3650");
  });

  it("is a whole number from one to the limit, given as text", () => {
    expect(["1", "7", `${MAX_REPORT_DAYS}`].map((text) => ReportDaysSchema.parse(text))).toEqual([
      1,
      7,
      MAX_REPORT_DAYS,
    ]);
  });

  it("refuses every other, with the rule said once", () => {
    for (const text of ["soon", "0.5", "0", "-1", "-0.5", `${MAX_REPORT_DAYS + 1}`]) {
      const read = ReportDaysSchema.safeParse(text);
      expect(
        read.error?.issues.map((issue) => issue.message),
        text,
      ).toEqual([REPORT_DAYS_RULE]);
    }
  });
});
