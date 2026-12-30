import { describe, expect, it } from "vitest";
import { DrainEndedNoticeSchema } from "../drain-notice.ts";

const OF_SHOP = {
  kind: "drain_ended",
  id: "order-1",
  scope: { kind: "project", organization: "acme", project: "shop" },
  since: 5,
  endedAt: 7,
  streamsWaiting: 2,
  goOnWith: "boros go",
};

describe("the notice of a drain that ended its work, as its schema reads it", () => {
  it.each([
    { of: "a project", notice: OF_SHOP },
    {
      of: "the installation, with no stream that waits",
      notice: { ...OF_SHOP, scope: { kind: "installation" }, streamsWaiting: 0 },
    },
  ])("is taken whole when it is of $of", ({ notice }) => {
    expect(DrainEndedNoticeSchema.parse(notice)).toStrictEqual(notice);
  });

  it.each([-1, 1.5])("counts no %s streams that wait", (streamsWaiting) => {
    expect(DrainEndedNoticeSchema.safeParse({ ...OF_SHOP, streamsWaiting }).success).toBe(false);
  });
});
