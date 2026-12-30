import { PolicySchema, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { takeIn } from "../../service/inbox.ts";
import { nextWake, runUntilIdle, startReadyStreams } from "../../service/run.ts";
import { askStreamAfter, eventTypesOf, parksOf, replaceNameInAfterOf } from "../../testing/after.ts";
import { ask, askOneStepAfter, carryingAtMost, shop, threeSteps } from "../../testing/divided.ts";
import { entriesInOrder } from "../../testing/entry-line.ts";
import { TEST_POLICY, TEST_PROJECT, type TestApplication, testApplication } from "../../testing/fakes.ts";
import { FakeInbox, waitingRequest } from "../../testing/inbox.ts";
import { MemoryStore } from "../../testing/memory-store.ts";
import {
  BLOG_OF_ACME,
  DRAIN_THAT_CANNOT_BE_READ,
  drainNaming,
  drainOn,
  liftDrainOn,
  newOrder,
  ON_BLOG,
  ON_INSTALLATION,
  ON_SHOP,
  PAUSE,
  planStreamOf,
  recordOrdersIn,
  SHOP_OF_ACME,
  SHOP_OF_RIVAL,
} from "../../testing/orders-to-hold-back.ts";
import { historyOf, oneStep, plan, statusOf, tell } from "../../testing/requests.ts";
import { withBlogBesideShop } from "../../testing/stopped-queues.ts";
import { giveOrderToHoldBack } from "../give-order.ts";

const ONE_PLACE = PolicySchema.parse({ ...TEST_POLICY, maxConcurrentStreams: 1 });
const beside = StreamIdSchema.parse("beside");
const [one, two, three] = [
  StreamIdSchema.parse("one"),
  StreamIdSchema.parse("two"),
  StreamIdSchema.parse("three"),
];

async function shopWithChain(policy = ONE_PLACE, store = new MemoryStore()): Promise<TestApplication> {
  const app = testApplication({ policy, store });
  await plan(app, beside, oneStep);
  await plan(app, one, oneStep);
  await askOneStepAfter(app, two, [one]);
  await askOneStepAfter(app, three, [two]);
  return app;
}

describe("a stream that has not started, under a drain", () => {
  it("starts when it is named, after what it comes after, and a held one that is older keeps no place from it", async () => {
    const store = new MemoryStore();
    const app = await shopWithChain(ONE_PLACE, store);
    const asked = await historyOf(app, beside);
    await drainOn(app, ON_SHOP, "two");
    for (const boros of [app, testApplication({ policy: ONE_PLACE, store, world: app.world })])
      await runUntilIdle(boros);
    expect(entriesInOrder(app)).toEqual([one, two]);
    expect(await historyOf(app, beside)).toEqual(asked);
    expect(await eventTypesOf(app, three)).toEqual(["StreamPlanned"]);
    expect(await nextWake(app)).toBeUndefined();

    await liftDrainOn(app, ON_SHOP);
    await runUntilIdle(app);
    expect(entriesInOrder(app)).toEqual([one, two, beside, three]);
  });

  it.each([
    { named: "shop", enter: ["shop-1", "shop-2", "shop-3"] },
    { named: "after-shop", enter: ["shop-1", "shop-2", "shop-3", "after-shop"] },
    { named: "shop-2", enter: ["shop-1", "shop-2"] },
  ])(
    "is every part of a divided stream that is named, and no part after a named one: $named",
    async (row) => {
      const app = testApplication({ policy: carryingAtMost(1) });
      await plan(app, beside, oneStep);
      await ask(app, shop, { steps: threeSteps });
      await askOneStepAfter(app, StreamIdSchema.parse("after-shop"), [shop]);
      expect((await statusOf(app, shop)).status).toBe("divided");
      await drainOn(app, ON_SHOP, row.named);
      await runUntilIdle(app);
      expect(entriesInOrder(app)).toEqual(row.enter);
    },
  );

  it("is still parked when what it comes after ended elsewhere, and taken up again without a start", async () => {
    const app = testApplication({});
    await plan(app, one, oneStep);
    await askStreamAfter(app, two, [one]);
    await drainOn(app, ON_SHOP);
    await tell(app, one, { type: "CancelStream" });
    await runUntilIdle(app);
    expect(await parksOf(app, two)).toMatchObject([{ reason: "after_ended", cameAfter: one }]);

    await plan(app, three, oneStep);
    await replaceNameInAfterOf(app, two, one, three);
    await runUntilIdle(app);
    expect(await eventTypesOf(app, two)).toEqual([
      ...["StreamPlanned", "StreamParked", "AfterReplaced", "StreamResumed"],
    ]);
    await liftDrainOn(app, ON_SHOP);
    await runUntilIdle(app);
    expect(entriesInOrder(app)).toEqual([three, two]);
  });

  it("is taken in when it is asked, or labelled in an issue, and waits", async () => {
    const inbox = new FakeInbox();
    const app = testApplication({ inbox });
    const issue = waitingRequest(1, "Sell maps");
    await drainOn(app, ON_SHOP);
    inbox.ask(TEST_PROJECT, issue);
    expect(await takeIn(app, TEST_PROJECT)).toEqual({ opened: [issue.stream], problems: [] });
    expect(inbox.written).toEqual([issue.stream]);
    expect((await ask(app, shop)).kind).toBe("accepted");
    await runUntilIdle(app);
    for (const id of [issue.stream, shop]) expect(await eventTypesOf(app, id)).toEqual(["StreamOpened"]);
    expect(app.world.log).toEqual([]);

    await liftDrainOn(app, ON_SHOP);
    await runUntilIdle(app);
    for (const id of [issue.stream, shop]) expect((await statusOf(app, id)).status).toBe("merged");
  });
});

async function twoProjects() {
  const app = withBlogBesideShop(testApplication({}));
  const inShop = await planStreamOf(app, SHOP_OF_ACME, "sell-books");
  const inBlog = await planStreamOf(app, BLOG_OF_ACME, "write-news");
  return { app, inShop, inBlog };
}

describe("the streams of two projects", () => {
  it("wait only in the one that is drained", async () => {
    const { app, inShop, inBlog } = await twoProjects();
    const inShopOfRival = await planStreamOf(app, SHOP_OF_RIVAL, "sell-pens");
    await drainOn(app, ON_SHOP);
    await runUntilIdle(app);
    expect(entriesInOrder(app).toSorted()).toEqual([inShopOfRival, inBlog]);
    expect(await eventTypesOf(app, inShop)).toEqual(["StreamPlanned"]);
  });

  it("wait in both under a drain of the installation, but for the ones it names", async () => {
    const { app, inShop, inBlog } = await twoProjects();
    const named = await planStreamOf(app, BLOG_OF_ACME, "write-more");
    await drainOn(app, ON_INSTALLATION, named);
    await runUntilIdle(app);
    expect(entriesInOrder(app)).toEqual([named]);

    await liftDrainOn(app, ON_INSTALLATION);
    await runUntilIdle(app);
    expect(entriesInOrder(app).toSorted()).toEqual([inShop, named, inBlog]);
  });

  it("pass a drain of the installation and one of their project only when each lets them", async () => {
    const { app, inShop, inBlog } = await twoProjects();
    await drainOn(app, ON_INSTALLATION, inShop, inBlog);
    await drainOn(app, ON_SHOP);
    await runUntilIdle(app);
    expect(entriesInOrder(app)).toEqual([inBlog]);

    await liftDrainOn(app, ON_SHOP);
    await runUntilIdle(app);
    expect(entriesInOrder(app)).toEqual([inBlog, inShop]);
  });
});

describe("an order that is no drain that can be read", () => {
  it.each([
    { order: "a drain that cannot be read", given: DRAIN_THAT_CANNOT_BE_READ },
    { order: "a pause", given: PAUSE },
  ])("lets no stream start, though a drain of the installation names it: $order", async ({ given }) => {
    const app = withBlogBesideShop(testApplication({}));
    await plan(app, one, oneStep);
    await drainOn(app, ON_INSTALLATION, one);
    await recordOrdersIn(app.store, newOrder(ON_SHOP, "of-shop", given));
    expect(await startReadyStreams(app)).toBe(0);
    expect(await eventTypesOf(app, one)).toEqual(["StreamPlanned"]);
    expect(await nextWake(app)).toBeUndefined();
  });

  it("is none for a project that only the order of another one reaches", async () => {
    const app = testApplication({});
    await plan(app, one, oneStep);
    await recordOrdersIn(app.store, newOrder(ON_BLOG, "of-blog", PAUSE));
    expect(await startReadyStreams(app)).toBe(1);
  });
});

describe("a drain given again with other names", () => {
  it("lets the ones named now start, and holds the ones named before that had not", async () => {
    const app = await shopWithChain(TEST_POLICY);
    await drainOn(app, ON_SHOP, "three");
    expect((await giveOrderToHoldBack(app, ON_SHOP, drainNaming("beside"))).kind).toBe("given");
    await runUntilIdle(app);
    expect(entriesInOrder(app)).toEqual([beside]);
  });
});
