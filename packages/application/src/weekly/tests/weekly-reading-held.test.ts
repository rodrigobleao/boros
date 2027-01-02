import { describe, expect, it } from "vitest";
import { looksRecordedIn } from "../../testing/daily-readings.ts";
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
import { findingOfWeek, streamOfShape, weekToRead } from "../../testing/weekly-readings.ts";

const ANSWER = {
  findings: [findingOfWeek({ question: "How do others keep a queue short?" })],
  unexplained: [],
  trends: [],
};

async function weekThatAsks() {
  const week = await weekToRead([streamOfShape("books", { retried: true })], ANSWER);
  const { app, read } = week;
  const readAll = async () => {
    expect(await read()).toEqual({ problems: [] });
    return (await looksRecordedIn(app)).flatMap(({ week, research }) => [
      ...(week ? ["week"] : []),
      ...(research ? ["research"] : []),
    ]);
  };
  return { ...week, readAll };
}

describe("the weekly reading of a project that an order holds back", () => {
  it.each([
    ["a drain of the project", newOrder(ON_SHOP, "of-shop", drainNaming()), ON_SHOP],
    ["a drain of the installation", newOrder(ON_INSTALLATION, "of-all", drainNaming()), ON_INSTALLATION],
    ["a pause of the project", newOrder(ON_SHOP, "of-shop", PAUSE), ON_SHOP],
  ])("does not start under %s, and does once it is lifted", async (_order, given, scope) => {
    const { app, readAll } = await weekThatAsks();
    await recordOrdersIn(app.store, given);
    expect(await readAll()).toEqual([]);
    expect(app.world.requests).toEqual([]);
    await liftDrainOn(app, scope);
    expect(await readAll()).toEqual(["week", "research"]);
  });

  it("starts while only another project is drained", async () => {
    const { app, readAll } = await weekThatAsks();
    await recordOrdersIn(app.store, newOrder(ON_BLOG, "of-blog", drainNaming()));
    expect(await readAll()).toEqual(["week", "research"]);
  });

  it("starts no research once an order came while the week was read, and does when it is lifted", async () => {
    const { app, readAll } = await weekThatAsks();
    app.world.onPropose = async () => {
      await recordOrdersIn(app.store, newOrder(ON_SHOP, "of-shop", drainNaming()));
      return ANSWER;
    };
    expect(await readAll()).toEqual(["week"]);
    expect(await readAll()).toEqual(["week"]);
    await liftDrainOn(app, ON_SHOP);
    expect(await readAll()).toEqual(["week", "research"]);
  });
});
