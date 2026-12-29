import { describe, expect, it } from "vitest";
import type { Awaitable, WorkTransaction } from "../../ports.ts";
import { type TestApplication, testApplication } from "../../testing/fakes.ts";
import { MemoryStore } from "../../testing/memory-store.ts";
import {
  drainNaming,
  ON_SHOP,
  PAUSE,
  planStreamOf,
  readOrdersIn,
  SHOP_OF_ACME,
} from "../../testing/orders-to-hold-back.ts";
import { readStopsOf, stopQueue } from "../../testing/stopped-queues.ts";
import { giveOrderToHoldBack, liftOrderToHoldBack } from "../give-order.ts";

const DEATH = new Error("The process died at a call of the store.");

class StoreThatDies extends MemoryStore {
  transactions = 0;
  calls: string[] = [];
  dyingAtCall = Number.POSITIVE_INFINITY;

  override transaction<Value>(work: (tx: WorkTransaction) => Awaitable<Value>): Promise<Value> {
    this.transactions += 1;
    return super.transaction((tx) =>
      work(
        new Proxy(tx, {
          get: (target, name) => {
            this.calls.push(String(name));
            if (this.calls.length >= this.dyingAtCall) throw DEATH;
            return Reflect.get(target, name);
          },
        }),
      ),
    );
  }

  countFromHere(dyingAtCall = Number.POSITIVE_INFINITY): void {
    this.transactions = 0;
    this.calls = [];
    this.dyingAtCall = dyingAtCall;
  }
}

async function shopThatDrains() {
  const store = new StoreThatDies();
  const app = testApplication({ store });
  await planStreamOf(app, SHOP_OF_ACME, "sell-books");
  await stopQueue(app);
  await giveOrderToHoldBack(app, ON_SHOP, drainNaming("sell-books"));
  store.countFromHere();
  return { app, store };
}

type Change = {
  readonly what: string;
  readonly change: (app: TestApplication) => Promise<unknown>;
  readonly calls: readonly string[];
  readonly kindsAfter: readonly string[];
};

const CHANGES: readonly Change[] = [
  {
    what: "an order that takes the place of another",
    change: (app) => giveOrderToHoldBack(app, ON_SHOP, PAUSE),
    calls: ["ordersToHoldBackOf", "recordLiftOfOrder", "recordOrderToHoldBack"],
    kindsAfter: ["drain lifted", "pause"],
  },
  {
    what: "a drain with other names",
    change: (app) => giveOrderToHoldBack(app, ON_SHOP, drainNaming()),
    calls: ["ordersToHoldBackOf", "recordLiftOfOrder", "recordOrderToHoldBack"],
    kindsAfter: ["drain lifted", "drain"],
  },
  {
    what: "a lift",
    change: (app) => liftOrderToHoldBack(app, ON_SHOP),
    calls: ["ordersToHoldBackOf", "recordLiftOfOrder"],
    kindsAfter: ["drain lifted"],
  },
];

async function kindsOfOrdersIn(store: MemoryStore): Promise<string[]> {
  const orders = await readOrdersIn(store, ON_SHOP);
  return orders.map(({ kind, liftedAt }) => (liftedAt === undefined ? kind : `${kind} lifted`));
}

describe("one transaction of the store", () => {
  it.each(CHANGES)("is all that $what takes, and it reads and changes no stopped queue", async (tried) => {
    const { app, store } = await shopThatDrains();
    const [stops, events] = [await readStopsOf(app), store.allEvents()];
    store.countFromHere();
    await tried.change(app);
    expect(store.transactions).toBe(1);
    expect(store.calls).toEqual(tried.calls);
    expect(await readStopsOf(app)).toEqual(stops);
    expect(stops).toHaveLength(1);
    expect(store.allEvents()).toEqual(events);
  });

  it.each(CHANGES)("records $what whole or not at all, and whole when it is asked again", async (tried) => {
    for (const [index] of tried.calls.entries()) {
      const { app, store } = await shopThatDrains();
      store.countFromHere(index + 1);
      await expect(tried.change(app)).rejects.toThrow(DEATH);
      store.countFromHere();
      expect(await kindsOfOrdersIn(store)).toEqual(["drain"]);

      for (const _time of ["first", "second"]) {
        await tried.change(app);
        expect(await kindsOfOrdersIn(store)).toEqual(tried.kindsAfter);
      }
    }
  });
});
