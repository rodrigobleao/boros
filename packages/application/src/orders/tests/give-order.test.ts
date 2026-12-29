import { describe, expect, it } from "vitest";
import { handClock } from "../../testing/clocks.ts";
import { callsIn } from "../../testing/deaths.ts";
import { testApplication } from "../../testing/fakes.ts";
import { MemoryStore } from "../../testing/memory-store.ts";
import {
  BLOG_OF_ACME,
  DRAIN_THAT_CANNOT_BE_READ,
  drainNaming,
  EVERY_SCOPE,
  newOrder,
  ON_INSTALLATION,
  ON_SHOP,
  PAUSE,
  planStreamOf,
  readOrdersIn,
  recordOrdersIn,
  SHOP_OF_ACME,
  SHOP_OF_RIVAL,
} from "../../testing/orders-to-hold-back.ts";
import { spoil } from "../../testing/unreadable.ts";
import { giveOrderToHoldBack, liftOrderToHoldBack } from "../give-order.ts";
import { MAX_STREAMS_NAMED_BY_DRAIN, type WhatIsOrdered } from "../order-to-hold-back.ts";

const START_MS = 1_000;

async function installationWithStreams() {
  const [store, clock] = [new MemoryStore(), handClock(START_MS)];
  const app = testApplication({ store, clock });
  await planStreamOf(app, SHOP_OF_ACME, "sell-books");
  await planStreamOf(app, SHOP_OF_ACME, "sell-maps");
  await planStreamOf(app, BLOG_OF_ACME, "write-news");
  await planStreamOf(app, SHOP_OF_RIVAL, "sell-pens");
  return { app, store, clock };
}

const THE_SAME_ORDERS: [what: string, first: WhatIsOrdered, again: WhatIsOrdered][] = [
  ["a pause", PAUSE, PAUSE],
  ["a drain that names none", drainNaming(), drainNaming()],
  [
    "a drain with its names in another order",
    drainNaming("sell-books", "sell-maps"),
    drainNaming("sell-maps", "sell-books"),
  ],
  ["a drain with a name said twice", drainNaming("sell-books"), drainNaming("sell-books", "sell-books")],
];

const OTHER_ORDERS: [what: string, first: WhatIsOrdered, next: WhatIsOrdered][] = [
  ["a drain after a pause", PAUSE, drainNaming()],
  ["a pause after a drain", drainNaming(), PAUSE],
  ["a drain that names one stream more", drainNaming("sell-books"), drainNaming("sell-books", "sell-maps")],
  ["a drain that names one stream less", drainNaming("sell-books", "sell-maps"), drainNaming("sell-maps")],
  ["a drain that names as many others", drainNaming("sell-books"), drainNaming("sell-maps")],
];

describe("giving an order to drain or to pause", () => {
  it.each(EVERY_SCOPE)("records it for its scope, from now on: %j", async (scope) => {
    for (const ordered of [PAUSE, drainNaming()]) {
      const { app, store } = await installationWithStreams();
      const order = { ...ordered, id: expect.any(String), scope, since: START_MS };
      expect(await giveOrderToHoldBack(app, scope, ordered)).toStrictEqual({ kind: "given", order });
      expect(await readOrdersIn(store, scope)).toStrictEqual([order]);
    }
  });

  it.each(THE_SAME_ORDERS)(
    "changes nothing when it is the one that stands: %s",
    async (_what, first, again) => {
      const { app, store, clock } = await installationWithStreams();
      await giveOrderToHoldBack(app, ON_SHOP, first);
      const [standing] = await readOrdersIn(store, ON_SHOP);

      clock.advance(5);
      expect(await giveOrderToHoldBack(app, ON_SHOP, again)).toEqual({
        kind: "stood_already",
        order: standing,
      });
      expect(await readOrdersIn(store, ON_SHOP)).toStrictEqual([{ ...standing, since: START_MS }]);
    },
  );

  it.each(OTHER_ORDERS)("takes the place of the one that stood: %s", async (_what, first, next) => {
    const { app, store, clock } = await installationWithStreams();
    await giveOrderToHoldBack(app, ON_SHOP, first);
    const [replaced] = await readOrdersIn(store, ON_SHOP);

    clock.advance(5);
    const order = { ...next, id: expect.any(String), scope: ON_SHOP, since: START_MS + 5 };
    expect(await giveOrderToHoldBack(app, ON_SHOP, next)).toStrictEqual({ kind: "given", order });
    const kept = await readOrdersIn(store, ON_SHOP);
    expect(kept).toStrictEqual([{ ...replaced, liftedAt: START_MS + 5 }, order]);
    expect(new Set(kept.map(({ id }) => id)).size).toBe(2);
  });

  it("is a new order after the same one was lifted, with a new instant", async () => {
    const { app, store, clock } = await installationWithStreams();
    await giveOrderToHoldBack(app, ON_SHOP, PAUSE);
    await liftOrderToHoldBack(app, ON_SHOP);
    clock.advance(5);
    expect(await giveOrderToHoldBack(app, ON_SHOP, PAUSE)).toMatchObject({ kind: "given" });
    expect(await readOrdersIn(store, ON_SHOP)).toMatchObject([
      { ...PAUSE, since: START_MS, liftedAt: START_MS },
      { ...PAUSE, since: START_MS + 5 },
    ]);
  });

  it("refuses a drain of a project that names what is no stream of it, with every such name, and records nothing", async () => {
    const { app, store } = await installationWithStreams();
    const drain = drainNaming("sell-books", "write-news", "sell-pens", "never-asked");
    const refused = { kind: "refused", namesOutsideScope: ["write-news", "sell-pens", "never-asked"] };
    expect(await giveOrderToHoldBack(app, ON_SHOP, drain)).toStrictEqual(refused);
    expect(await readOrdersIn(store, ON_SHOP)).toEqual([]);

    await giveOrderToHoldBack(app, ON_SHOP, PAUSE);
    const standing = await readOrdersIn(store, ON_SHOP);
    expect(await giveOrderToHoldBack(app, ON_SHOP, drain)).toStrictEqual(refused);
    expect(await readOrdersIn(store, ON_SHOP)).toStrictEqual(standing);
  });

  it("lets a drain of the installation name a stream of any project, and refuses what is no stream", async () => {
    const { app, store } = await installationWithStreams();
    const ofAnyProject = ["sell-books", "write-news", "sell-pens"];
    expect(
      await giveOrderToHoldBack(app, ON_INSTALLATION, drainNaming(...ofAnyProject, "never-asked")),
    ).toStrictEqual({ kind: "refused", namesOutsideScope: ["never-asked"] });
    expect(await readOrdersIn(store, ON_INSTALLATION)).toEqual([]);

    await giveOrderToHoldBack(app, ON_INSTALLATION, drainNaming(...ofAnyProject));
    expect(await readOrdersIn(store, ON_INSTALLATION)).toMatchObject([{ streams: ofAnyProject }]);
  });

  it("takes the name of a stream whose log can be read only in part", async () => {
    const { app, store } = await installationWithStreams();
    const drain = drainNaming(await planStreamOf(app, SHOP_OF_ACME, "sell-globes"));
    for (const name of drain.streams) await spoil(store, name);
    expect(await giveOrderToHoldBack(app, ON_SHOP, drain)).toMatchObject({ kind: "given", order: drain });
  });

  it("fails for a drain with more names than one may have, and leaves the order that stood", async () => {
    const { app, store } = await installationWithStreams();
    await giveOrderToHoldBack(app, ON_SHOP, PAUSE);
    const standing = await readOrdersIn(store, ON_SHOP);
    await expect(giveOrderToHoldBack(app, ON_SHOP, DRAIN_THAT_CANNOT_BE_READ)).rejects.toThrow(
      String(MAX_STREAMS_NAMED_BY_DRAIN),
    );
    expect(await readOrdersIn(store, ON_SHOP)).toStrictEqual(standing);
  });
});

describe("lifting an order", () => {
  it.each(EVERY_SCOPE)(
    "ends the one that stands and keeps it, the same when done twice: %j",
    async (scope) => {
      const { app, store, clock } = await installationWithStreams();
      await giveOrderToHoldBack(app, scope, PAUSE);
      const [standing] = await readOrdersIn(store, scope);

      clock.advance(5);
      const lifted = { ...standing, liftedAt: START_MS + 5 };
      expect(await liftOrderToHoldBack(app, scope)).toStrictEqual({ kind: "lifted", order: lifted });
      expect(await readOrdersIn(store, scope)).toStrictEqual([lifted]);
      clock.advance(5);
      expect(await liftOrderToHoldBack(app, scope)).toStrictEqual({ kind: "none_stood" });
      expect(await readOrdersIn(store, scope)).toStrictEqual([lifted]);
    },
  );

  it("says that none stood where none was ever given", async () => {
    const { app, store } = await installationWithStreams();
    await giveOrderToHoldBack(app, ON_SHOP, PAUSE);
    expect(await liftOrderToHoldBack(app, ON_INSTALLATION)).toStrictEqual({ kind: "none_stood" });
    expect(await readOrdersIn(store, ON_INSTALLATION)).toEqual([]);
  });
});

describe("an order that stands and cannot be read", () => {
  const unread = { id: "spoiled", scope: ON_SHOP, since: 5, kind: "unreadable" };

  async function installationWithUnreadOrder() {
    const installation = await installationWithStreams();
    await recordOrdersIn(installation.store, newOrder(ON_SHOP, "spoiled", DRAIN_THAT_CANNOT_BE_READ));
    return installation;
  }

  it("can be lifted, and is kept", async () => {
    const { app, store } = await installationWithUnreadOrder();
    const lifted = { ...unread, liftedAt: START_MS };
    expect(await liftOrderToHoldBack(app, ON_SHOP)).toStrictEqual({ kind: "lifted", order: lifted });
    expect(await readOrdersIn(store, ON_SHOP)).toStrictEqual([lifted]);
  });

  it.each([PAUSE, drainNaming()])(
    "is the same as no order that is given, so it is replaced: %j",
    async (next) => {
      const { app, store } = await installationWithUnreadOrder();
      expect(await giveOrderToHoldBack(app, ON_SHOP, next)).toMatchObject({ kind: "given", order: next });
      expect(await readOrdersIn(store, ON_SHOP)).toMatchObject([{ ...unread, liftedAt: START_MS }, next]);
    },
  );
});

describe("what giving and lifting an order touch", () => {
  it("is no port but the store, so there is no call around which the process may die", async () => {
    const { app } = await installationWithStreams();
    const giveTwoAndLift = async (living: typeof app) => {
      await giveOrderToHoldBack(living, ON_SHOP, drainNaming("sell-books"));
      await giveOrderToHoldBack(living, ON_SHOP, PAUSE);
      await liftOrderToHoldBack(living, ON_SHOP);
    };
    expect(await callsIn(app, giveTwoAndLift)).toBe(0);
  });
});
