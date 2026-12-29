import { StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { MemoryStore } from "../../testing/memory-store.ts";
import {
  DRAIN_THAT_CANNOT_BE_READ,
  drainNaming,
  instantOfMs,
  newOrder,
  ON_BLOG,
  ON_INSTALLATION,
  ON_SHOP,
  ON_SHOP_OF_RIVAL,
  PAUSE,
  recordOrdersIn,
  SHOP_OF_ACME,
} from "../../testing/orders-to-hold-back.ts";
import type { NewOrderToHoldBack } from "../order-to-hold-back.ts";
import { isStreamNamedByEveryDrain, readWhatHoldsBackProject } from "../what-holds-back.ts";

const drainOfAll = newOrder(ON_INSTALLATION, "drain-of-all", drainNaming("sell-books", "sell-maps"));
const pauseOfAll = newOrder(ON_INSTALLATION, "pause-of-all", PAUSE);
const drainOfShop = newOrder(ON_SHOP, "drain-of-shop", drainNaming("sell-maps", "sell-pens"));
const pauseOfShop = newOrder(ON_SHOP, "pause-of-shop", PAUSE);
const unreadOfAll = newOrder(ON_INSTALLATION, "unread-of-all", DRAIN_THAT_CANNOT_BE_READ);
const unreadOfShop = newOrder(ON_SHOP, "unread-of-shop", DRAIN_THAT_CANNOT_BE_READ);

const asUnread = ({ id, scope, since }: NewOrderToHoldBack) => ({ id, scope, since, kind: "unreadable" });

const readIn = (store: MemoryStore) => store.transaction((tx) => readWhatHoldsBackProject(tx, SHOP_OF_ACME));

async function whatHoldsBackShopUnder(...orders: NewOrderToHoldBack[]) {
  const store = new MemoryStore();
  await recordOrdersIn(store, ...orders);
  return readIn(store);
}

describe("what holds back a project", () => {
  it("is nothing with no order, and under the orders of other projects", async () => {
    expect(await whatHoldsBackShopUnder()).toStrictEqual({ kind: "nothing" });
    const ofOthers = [newOrder(ON_BLOG, "of-blog", PAUSE), newOrder(ON_SHOP_OF_RIVAL, "of-rival", PAUSE)];
    expect(await whatHoldsBackShopUnder(...ofOthers)).toStrictEqual({ kind: "nothing" });
  });

  it.each([
    { orders: [pauseOfAll], pauses: [pauseOfAll] },
    { orders: [pauseOfShop], pauses: [pauseOfShop] },
    { orders: [pauseOfAll, drainOfShop], pauses: [pauseOfAll] },
    { orders: [drainOfAll, pauseOfShop], pauses: [pauseOfShop] },
    { orders: [pauseOfShop, pauseOfAll], pauses: [pauseOfAll, pauseOfShop] },
  ])("is a pause when either scope has one, whatever the other has: $pauses", async ({ orders, pauses }) => {
    expect(await whatHoldsBackShopUnder(...orders)).toStrictEqual({ kind: "pause", pauses });
  });

  it.each([
    { orders: [unreadOfAll], pauses: [asUnread(unreadOfAll)] },
    { orders: [drainOfAll, unreadOfShop], pauses: [asUnread(unreadOfShop)] },
    { orders: [unreadOfAll, pauseOfShop], pauses: [asUnread(unreadOfAll), pauseOfShop] },
  ])("is a pause under an order that cannot be read: $pauses", async ({ orders, pauses }) => {
    expect(await whatHoldsBackShopUnder(...orders)).toStrictEqual({ kind: "pause", pauses });
  });

  it.each([{ drains: [drainOfAll] }, { drains: [drainOfShop] }, { drains: [drainOfAll, drainOfShop] }])(
    "is each drain that reaches it, with the names of each apart, when no pause does: $drains",
    async ({ drains }) => {
      expect(await whatHoldsBackShopUnder(...drains)).toStrictEqual({ kind: "drain", drains });
    },
  );

  it("is what still stands once an order is lifted", async () => {
    const store = new MemoryStore();
    await recordOrdersIn(store, pauseOfAll, unreadOfShop);
    const lift = ({ id }: NewOrderToHoldBack) =>
      store.transaction((tx) => tx.recordLiftOfOrder(id, instantOfMs(9)));

    await lift(pauseOfAll);
    expect(await readIn(store)).toStrictEqual({ kind: "pause", pauses: [asUnread(unreadOfShop)] });
    await recordOrdersIn(store, drainOfAll);
    await lift(unreadOfShop);
    expect(await readIn(store)).toStrictEqual({ kind: "drain", drains: [drainOfAll] });
    await lift(drainOfAll);
    expect(await readIn(store)).toStrictEqual({ kind: "nothing" });
  });
});

describe("a stream under two drains", () => {
  it.each([
    ["sell-maps", true],
    ["sell-books", false],
    ["sell-pens", false],
    ["sell-globes", false],
  ])("passes only when both name it: %s", async (name, passes) => {
    const held = await whatHoldsBackShopUnder(drainOfAll, drainOfShop);
    const drains = held.kind === "drain" ? held.drains : [];
    expect(drains).toHaveLength(2);
    expect(isStreamNamedByEveryDrain(StreamIdSchema.parse(name), drains)).toBe(passes);
  });
});
