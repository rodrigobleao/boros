import { describe, expect, it } from "vitest";
import { MAX_CHECKS_OF_WEEK } from "../improve.ts";
import { ProjectConfigSchema } from "../project.ts";

const shop = { id: "shop", organization: "acme", repository: "/data/shop.git" };
const HOUR = { at: "07:00", zone: "UTC" };
const improveOf = (improve: unknown) => ProjectConfigSchema.safeParse({ ...shop, improve });

describe("how much boros may ask of a project by itself", () => {
  it("is nothing unless the project says so", () => {
    expect(ProjectConfigSchema.parse(shop).improve).toBeUndefined();
  });

  it("is one request a day and one stream at a time when the project only says yes", () => {
    expect(improveOf({}).data?.improve).toEqual({ perDay: 1, open: 1, ...HOUR });
  });

  it("is what the project says, from one of each to six requests a day and four streams at once", () => {
    expect(improveOf({ perDay: 1, open: 1 }).success).toBe(true);
    expect(improveOf({ perDay: 6, open: 4 }).data?.improve).toEqual({ perDay: 6, open: 4, ...HOUR });
  });

  it.each([
    ["no request a day", { perDay: 0 }],
    ["more requests a day than six", { perDay: 7 }],
    ["a part of a request", { perDay: 1.5 }],
    ["no stream at a time", { open: 0 }],
    ["more streams at once than four", { open: 5 }],
    ["a part of a stream", { open: 1.5 }],
    ["a key that boros does not know", { perWeek: 3 }],
  ])("is refused when it says %s", (_what, improve) => {
    expect(improveOf(improve).success).toBe(false);
  });
});

describe("the checks that the reading of a week tells of", () => {
  const forge = {
    remote: { url: "https://github.com/acme/shop.git", credentials: ["hand-it-over"] },
    checks: { repository: "acme/shop" },
  };
  const readOf = (checks: unknown, more: object = forge) =>
    ProjectConfigSchema.safeParse({ ...shop, ...more, improve: { weekly: { checks } } });
  const manyNames = (count: number) => Array.from({ length: count }, (_, index) => `check ${index}`);

  it("are those that the project names, from one to twenty, and none when it names none", () => {
    expect(readOf(["audit", "whole tests"]).data?.improve?.weekly?.checks).toEqual(["audit", "whole tests"]);
    expect(readOf(manyNames(MAX_CHECKS_OF_WEEK)).success).toBe(true);
    expect(MAX_CHECKS_OF_WEEK).toBe(20);
    expect(improveOf({ weekly: {} }).data?.improve?.weekly).not.toHaveProperty("checks");
  });

  it.each([
    ["no check", []],
    ["more checks than twenty", manyNames(MAX_CHECKS_OF_WEEK + 1)],
    ["a check with no name", [""]],
    ["a name alone", "audit"],
  ])("are refused when the project names %s", (_what, checks) => {
    expect(readOf(checks).success).toBe(false);
  });

  it("are refused in a project that says nowhere where its checks run", () => {
    const { error } = readOf(["audit"], {});
    expect(error?.issues).toMatchObject([
      {
        path: ["improve", "weekly", "checks"],
        message:
          "A weekly reading that names checks asks the forge about them, so the project says where they run, in checks.",
      },
    ]);
  });
});

describe("the hour at which the work of a project is read", () => {
  it.each(["00:00", "09:59", "19:30", "20:05", "23:59"])("is what the project says: %s", (hour) => {
    expect(improveOf({ at: hour }).data?.improve?.at).toBe(hour);
  });

  it.each(["24:00", "7:00", "07:60", "30:00", "0700", "07:00:00", " 07:00", "seven"])(
    "is refused, with how to write it, when it is no time of a day of 24 hours: %s",
    (hour) => {
      expect(improveOf({ at: hour }).error?.issues.map(({ message }) => message)).toEqual([
        "The hour of the daily reading is written HH:MM, on a day of 24 hours, as 07:00.",
      ]);
    },
  );

  it.each(["America/Sao_Paulo", "Asia/Kolkata", "UTC"])("is of the time zone it names: %s", (zone) => {
    expect(improveOf({ zone }).data?.improve?.zone).toBe(zone);
  });

  it.each(["Nowhere/Land", ""])("is refused, saying so, when no time zone has the name: %j", (zone) => {
    expect(improveOf({ zone }).error?.issues).toMatchObject([
      {
        path: ["improve", "zone"],
        message: `No time zone is known by the name "${zone}": write one as America/Sao_Paulo or UTC.`,
      },
    ]);
  });
});

describe("the day and the hour at which the week of a project is read", () => {
  const weeklyOf = (weekly: unknown) => improveOf({ weekly });

  it("are of no project that does not say weekly, and a Monday at no hour of its own when it says no more", () => {
    expect(improveOf({}).data?.improve?.weekly).toBeUndefined();
    expect(weeklyOf({}).data?.improve).toEqual({ perDay: 1, open: 1, ...HOUR, weekly: { day: "monday" } });
  });

  it.each(["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"])(
    "are what the project says: %s",
    (day) => {
      expect(weeklyOf({ day, at: "23:59" }).data?.improve?.weekly).toEqual({ day, at: "23:59" });
    },
  );

  it.each([
    ["a day that there is not", { day: "Monday" }],
    ["a zone of its own", { zone: "UTC" }],
    ["yes alone", true],
  ])("are refused when it says %s", (_what, weekly) => {
    expect(weeklyOf(weekly).success).toBe(false);
  });

  it.each(["24:00", "7:00", " 07:00"])(
    "are refused, with how to write it, at no time of a day: %j",
    (hour) => {
      expect(weeklyOf({ at: hour }).error?.issues.map(({ message }) => message)).toEqual([
        "The hour of the weekly reading is written HH:MM, on a day of 24 hours, as 07:00.",
      ]);
    },
  );
});
