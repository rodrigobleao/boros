import { describe, expect, it } from "vitest";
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
