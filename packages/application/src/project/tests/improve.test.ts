import { describe, expect, it } from "vitest";
import { ProjectConfigSchema } from "../project.ts";

const shop = { id: "shop", organization: "acme", repository: "/data/shop.git" };
const improveOf = (improve: unknown) => ProjectConfigSchema.safeParse({ ...shop, improve });

describe("how much boros may ask of a project by itself", () => {
  it("is nothing unless the project says so", () => {
    expect(ProjectConfigSchema.parse(shop).improve).toBeUndefined();
  });

  it("is one request a day and one stream at a time when the project only says yes", () => {
    expect(improveOf({}).data?.improve).toEqual({ perDay: 1, open: 1 });
  });

  it("is what the project says, from one of each to six requests a day and four streams at once", () => {
    expect(improveOf({ perDay: 1, open: 1 }).success).toBe(true);
    expect(improveOf({ perDay: 6, open: 4 }).data?.improve).toEqual({ perDay: 6, open: 4 });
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
