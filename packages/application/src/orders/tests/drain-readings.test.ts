import { describe, expect, it } from "vitest";
import { finding, parkedStream, projectToRead } from "../../testing/daily-readings.ts";
import type { TestApplication } from "../../testing/fakes.ts";
import {
  drainNaming,
  liftDrainOn,
  newOrder,
  ON_BLOG,
  ON_INSTALLATION,
  ON_SHOP,
  PAUSE,
  recordOrdersIn,
} from "../../testing/orders-to-hold-back.ts";
import { issuesUnderReading } from "../../testing/readings-of-issues.ts";

type Reader = {
  readonly app: TestApplication;
  readonly read: () => Promise<{ readonly problems: readonly string[] }>;
  readonly asked: () => readonly unknown[];
  readonly looks: () => Promise<readonly unknown[]>;
};

const daysToRead = (): Promise<Reader> => projectToRead([parkedStream("books")], [finding()]);
const quietDaysToRead = (): Promise<Reader> => projectToRead([]);
const issuesToRead = async (): Promise<Reader> => issuesUnderReading({ issues: 1 });

const HOLDING_SHOP = [
  { order: "a drain of the project", given: newOrder(ON_SHOP, "of-shop", drainNaming()), scope: ON_SHOP },
  {
    order: "a drain of the installation",
    given: newOrder(ON_INSTALLATION, "of-all", drainNaming()),
    scope: ON_INSTALLATION,
  },
  { order: "a pause of the project", given: newOrder(ON_SHOP, "of-shop", PAUSE), scope: ON_SHOP },
];

describe.each([
  { reading: "the daily reading", toRead: daysToRead, runs: 1 },
  { reading: "a daily reading of quiet days", toRead: quietDaysToRead, runs: 0 },
  { reading: "the reading of the open issues", toRead: issuesToRead, runs: 1 },
])("$reading", ({ toRead, runs }) => {
  it.each(HOLDING_SHOP)(
    "does not start under $order, and does once it is lifted",
    async ({ given, scope }) => {
      const { app, read, asked, looks } = await toRead();
      await recordOrdersIn(app.store, given);
      expect(await read()).toEqual({ problems: [] });
      expect(asked()).toHaveLength(0);
      expect(await looks()).toEqual([]);

      await liftDrainOn(app, scope);
      await read();
      expect(asked()).toHaveLength(runs);
      expect((await looks()).length).toBeGreaterThan(0);
    },
  );

  it("starts while only another project is drained", async () => {
    const { app, read, asked, looks } = await toRead();
    await recordOrdersIn(app.store, newOrder(ON_BLOG, "of-blog", drainNaming()));
    await read();
    expect(asked()).toHaveLength(runs);
    expect((await looks()).length).toBeGreaterThan(0);
  });
});

describe("the forge of a drained project", () => {
  it("is not asked for its open issues", async () => {
    const { app, read, openIssues } = issuesUnderReading({ issues: 1 });
    await recordOrdersIn(app.store, newOrder(ON_SHOP, "of-shop", drainNaming()));
    openIssues.listOpenIssues = () => Promise.reject(new Error("The forge was asked."));
    expect(await read()).toEqual({ problems: [] });
  });
});
