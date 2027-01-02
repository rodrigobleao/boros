import { describe, expect, it } from "vitest";
import { handClock } from "../../testing/clocks.ts";
import { type TestApplication, testApplication } from "../../testing/fakes.ts";
import {
  drainNaming,
  newOrder,
  ON_BLOG,
  ON_INSTALLATION,
  ON_SHOP,
  ON_SHOP_OF_RIVAL,
  PAUSE,
  planStreamOf,
  readOrdersIn,
  recordOrdersIn,
  SHOP_OF_RIVAL,
} from "../../testing/orders-to-hold-back.ts";
import { withBlogBesideShop } from "../../testing/stopped-queues.ts";
import { giveOrderToGoOn } from "../go-on.ts";
import type { NewOrderToHoldBack } from "../order-to-hold-back.ts";

const ofShop = newOrder(ON_SHOP, "of-shop", PAUSE, 5);
const ofBlog = newOrder(ON_BLOG, "of-blog", drainNaming(), 6);
const ofAll = newOrder(ON_INSTALLATION, "of-all", drainNaming(), 7);
const ofRival = newOrder(ON_SHOP_OF_RIVAL, "of-rival", PAUSE, 8);

async function twoProjectsUnder(...orders: NewOrderToHoldBack[]): Promise<TestApplication> {
  const app = withBlogBesideShop(testApplication({ clock: handClock() }));
  await recordOrdersIn(app.store, ...orders);
  return app;
}

describe("giving the order to go on", () => {
  it("lifts the order of its scope alone, and finds no other that holds", async () => {
    const app = await twoProjectsUnder(ofShop, ofBlog);
    const answer = await giveOrderToGoOn(app, ON_SHOP);
    expect(answer).toEqual({
      kind: "lifted",
      order: { ...ofShop, liftedAt: app.clock.now() },
      stillStanding: [],
    });
    expect(await readOrdersIn(app.store, ON_SHOP)).toEqual([{ ...ofShop, liftedAt: app.clock.now() }]);
    expect(await readOrdersIn(app.store, ON_BLOG)).toEqual([ofBlog]);
  });

  it("for a project, finds the order of the installation that still holds it", async () => {
    const app = await twoProjectsUnder(ofShop, ofBlog, ofAll);
    expect(await giveOrderToGoOn(app, ON_SHOP)).toMatchObject({ kind: "lifted", stillStanding: [ofAll] });
    expect(await giveOrderToGoOn(app, ON_SHOP)).toEqual({ kind: "none_stood", stillStanding: [ofAll] });
  });

  it("for the installation, finds the orders of its projects, each once, and of those that only have a stream there", async () => {
    const app = await twoProjectsUnder(ofShop, ofBlog, ofAll, ofRival);
    await planStreamOf(app, SHOP_OF_RIVAL, "of-the-rival");
    await planStreamOf(app, SHOP_OF_RIVAL, "of-the-rival-too");
    expect(await giveOrderToGoOn(app, ON_INSTALLATION)).toMatchObject({
      kind: "lifted",
      order: ofAll,
      stillStanding: [ofShop, ofBlog, ofRival],
    });
  });

  it("finds no order that was lifted before", async () => {
    const app = await twoProjectsUnder(ofShop, ofAll);
    await giveOrderToGoOn(app, ON_SHOP);
    expect(await giveOrderToGoOn(app, ON_INSTALLATION)).toMatchObject({ kind: "lifted", stillStanding: [] });
    expect(await giveOrderToGoOn(app, ON_SHOP)).toEqual({ kind: "none_stood", stillStanding: [] });
  });
});
