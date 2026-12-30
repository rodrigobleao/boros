import { describe, expect, it } from "vitest";
import { OrderIdSchema } from "../orders/order-to-hold-back.ts";
import type { Awaitable, WorkStore } from "../ports.ts";
import {
  DRAIN_THAT_CANNOT_BE_READ,
  drainNaming,
  EVERY_SCOPE,
  instantOfMs,
  newOrder,
  ON_BLOG,
  ON_INSTALLATION,
  ON_SHOP,
  ON_SHOP_OF_RIVAL,
  PAUSE,
  readOrdersIn,
  recordOrdersIn,
} from "./orders-to-hold-back.ts";

const orderId = (id: string) => OrderIdSchema.parse(id);

const liftIn = (store: WorkStore, id: string, ms: number) =>
  store.transaction((tx) => tx.recordLiftOfOrder(orderId(id), instantOfMs(ms)));
const tellOwnerIn = (store: WorkStore, id: string, ms: number) =>
  store.transaction((tx) => tx.recordOwnerToldOfOrder(orderId(id), instantOfMs(ms)));
const recordNotTakenIn = (store: WorkStore, id: string, ms: number) =>
  store.transaction((tx) => tx.recordNoticeOfOrderNotTaken(orderId(id), instantOfMs(ms)));

export function describeOrdersToHoldBack(
  name: string,
  open: () => Awaitable<WorkStore>,
  again: (store: WorkStore) => Awaitable<WorkStore>,
): void {
  describe(`${name}, as the record of the orders to drain and to pause`, () => {
    it("has none for any scope while nothing was recorded, however often it is asked", async () => {
      const store = await open();
      for (const scope of [...EVERY_SCOPE, ...EVERY_SCOPE])
        expect(await readOrdersIn(store, scope)).toEqual([]);
      await store.close();
    });

    it("gives the orders of a scope whole, in the order they were recorded, and only those", async () => {
      const store = await open();
      await recordOrdersIn(store, newOrder(ON_INSTALLATION, "order-z", drainNaming()));
      await liftIn(store, "order-z", 6);
      await recordOrdersIn(
        store,
        newOrder(ON_INSTALLATION, "order-a", drainNaming("sell-maps", "sell-books")),
      );
      await recordOrdersIn(
        store,
        newOrder(ON_SHOP, "of-shop", PAUSE),
        newOrder(ON_BLOG, "of-blog", drainNaming("write-news")),
      );
      await recordOrdersIn(store, newOrder(ON_SHOP_OF_RIVAL, "of-rival", PAUSE));

      const ofInstallation = [
        { ...newOrder(ON_INSTALLATION, "order-z", drainNaming()), liftedAt: 6 },
        newOrder(ON_INSTALLATION, "order-a", drainNaming("sell-maps", "sell-books")),
      ];
      expect(await readOrdersIn(store, ON_INSTALLATION)).toStrictEqual(ofInstallation);
      expect(await readOrdersIn(store, ON_INSTALLATION)).toStrictEqual(ofInstallation);
      expect(await readOrdersIn(store, ON_SHOP)).toStrictEqual([newOrder(ON_SHOP, "of-shop", PAUSE)]);
      expect(await readOrdersIn(store, ON_BLOG)).toStrictEqual([
        newOrder(ON_BLOG, "of-blog", drainNaming("write-news")),
      ]);
      expect(await readOrdersIn(store, ON_SHOP_OF_RIVAL)).toStrictEqual([
        newOrder(ON_SHOP_OF_RIVAL, "of-rival", PAUSE),
      ]);
      await store.close();
    });

    it("keeps one record of an order that is recorded twice, the first, also once it was lifted and whatever scope it names", async () => {
      const store = await open();
      await recordOrdersIn(store, newOrder(ON_SHOP, "order-1", PAUSE));
      await recordOrdersIn(
        store,
        newOrder(ON_SHOP, "order-1", PAUSE, 7),
        newOrder(ON_BLOG, "order-1", PAUSE),
      );
      expect(await readOrdersIn(store, ON_SHOP)).toEqual([newOrder(ON_SHOP, "order-1", PAUSE)]);
      expect(await readOrdersIn(store, ON_BLOG)).toEqual([]);

      await liftIn(store, "order-1", 9);
      await recordOrdersIn(store, newOrder(ON_SHOP, "order-1", PAUSE));
      expect(await readOrdersIn(store, ON_SHOP)).toEqual([
        { ...newOrder(ON_SHOP, "order-1", PAUSE), liftedAt: 9 },
      ]);
      await store.close();
    });

    it("records no second order of a scope while one stands, and records it once that one was lifted", async () => {
      for (const scope of EVERY_SCOPE) {
        const store = await open();
        await recordOrdersIn(
          store,
          newOrder(scope, "order-1", PAUSE),
          newOrder(scope, "order-2", drainNaming()),
        );
        expect(await readOrdersIn(store, scope)).toEqual([newOrder(scope, "order-1", PAUSE)]);

        await liftIn(store, "order-1", 8);
        await recordOrdersIn(
          store,
          newOrder(scope, "order-2", drainNaming()),
          newOrder(scope, "order-3", PAUSE),
        );
        expect(await readOrdersIn(store, scope)).toEqual([
          { ...newOrder(scope, "order-1", PAUSE), liftedAt: 8 },
          newOrder(scope, "order-2", drainNaming()),
        ]);
        await store.close();
      }
    });

    it("lifts the one order it is told, keeps it with the first instant when told twice, and lifts none it does not know", async () => {
      const store = await open();
      await recordOrdersIn(
        store,
        ...EVERY_SCOPE.map((scope, index) => newOrder(scope, `order-${index}`, PAUSE)),
      );
      await liftIn(store, "order-1", 8);
      await liftIn(store, "order-1", 9);
      await liftIn(store, "order-unknown", 9);

      expect(await readOrdersIn(store, ON_SHOP)).toStrictEqual([
        { ...newOrder(ON_SHOP, "order-1", PAUSE), liftedAt: 8 },
      ]);
      expect(await readOrdersIn(store, ON_INSTALLATION)).toStrictEqual([
        newOrder(ON_INSTALLATION, "order-0", PAUSE),
      ]);
      expect(await readOrdersIn(store, ON_BLOG)).toStrictEqual([newOrder(ON_BLOG, "order-2", PAUSE)]);
      expect(await readOrdersIn(store, ON_SHOP_OF_RIVAL)).toStrictEqual([
        newOrder(ON_SHOP_OF_RIVAL, "order-3", PAUSE),
      ]);
      await store.close();
    });

    it("keeps when the owner was told of one order, the first instant when told twice, before and after it is lifted", async () => {
      const store = await open();
      await recordOrdersIn(
        store,
        newOrder(ON_INSTALLATION, "order-1", drainNaming()),
        newOrder(ON_SHOP, "order-2", drainNaming()),
      );
      await tellOwnerIn(store, "order-1", 7);
      await tellOwnerIn(store, "order-1", 8);
      await tellOwnerIn(store, "order-unknown", 8);
      const told = { ...newOrder(ON_INSTALLATION, "order-1", drainNaming()), ownerToldAt: 7 };
      expect(await readOrdersIn(store, ON_INSTALLATION)).toStrictEqual([told]);
      expect(await readOrdersIn(store, ON_SHOP)).toStrictEqual([newOrder(ON_SHOP, "order-2", drainNaming())]);

      await liftIn(store, "order-1", 9);
      await liftIn(store, "order-2", 9);
      await tellOwnerIn(store, "order-2", 10);
      expect(await readOrdersIn(store, ON_INSTALLATION)).toStrictEqual([{ ...told, liftedAt: 9 }]);
      expect(await readOrdersIn(store, ON_SHOP)).toStrictEqual([
        { ...newOrder(ON_SHOP, "order-2", drainNaming()), ownerToldAt: 10, liftedAt: 9 },
      ]);
      await store.close();
    });

    it("keeps when the notice of one order was last not taken, the last instant when told twice, also once a process starts again, and beside the owner being told", async () => {
      const before = await open();
      const [first, second] = [
        newOrder(ON_INSTALLATION, "order-1", drainNaming()),
        newOrder(ON_SHOP, "order-2", drainNaming()),
      ];
      await recordOrdersIn(before, first, second);
      for (const ms of [7, 8, 8]) await recordNotTakenIn(before, "order-1", ms);
      await recordNotTakenIn(before, "order-unknown", 9);

      const store = await again(before);
      expect(await readOrdersIn(store, ON_INSTALLATION)).toStrictEqual([
        { ...first, lastNoticeNotTakenAt: 8 },
      ]);
      expect(await readOrdersIn(store, ON_SHOP)).toStrictEqual([second]);
      await tellOwnerIn(store, "order-1", 9);
      expect(await readOrdersIn(store, ON_INSTALLATION)).toStrictEqual([
        { ...first, lastNoticeNotTakenAt: 8, ownerToldAt: 9 },
      ]);
      await store.close();
    });

    it("changes nothing in a transaction that fails halfway", async () => {
      const store = await open();
      await recordOrdersIn(store, newOrder(ON_INSTALLATION, "order-1", PAUSE));
      const cut = new Error("The process died after the orders were written.");
      const failing = store.transaction(async (tx) => {
        await tx.recordOwnerToldOfOrder(orderId("order-1"), instantOfMs(6));
        await tx.recordNoticeOfOrderNotTaken(orderId("order-1"), instantOfMs(6));
        await tx.recordLiftOfOrder(orderId("order-1"), instantOfMs(6));
        await tx.recordOrderToHoldBack(newOrder(ON_INSTALLATION, "order-2", drainNaming()));
        expect(await tx.ordersToHoldBackOf(ON_INSTALLATION)).toEqual([
          {
            ...newOrder(ON_INSTALLATION, "order-1", PAUSE),
            ownerToldAt: 6,
            lastNoticeNotTakenAt: 6,
            liftedAt: 6,
          },
          newOrder(ON_INSTALLATION, "order-2", drainNaming()),
        ]);
        throw cut;
      });
      await expect(failing).rejects.toThrow(cut);
      expect(await readOrdersIn(store, ON_INSTALLATION)).toEqual([
        newOrder(ON_INSTALLATION, "order-1", PAUSE),
      ]);
      await store.close();
    });

    it("gives an order that cannot be read in its place, as one that it cannot read: it stands until it is lifted", async () => {
      const store = await open();
      await recordOrdersIn(store, newOrder(ON_SHOP, "order-1", PAUSE));
      await liftIn(store, "order-1", 5);
      await recordOrdersIn(
        store,
        newOrder(ON_SHOP, "order-2", DRAIN_THAT_CANNOT_BE_READ),
        newOrder(ON_SHOP, "order-3", PAUSE),
      );
      const first = { ...newOrder(ON_SHOP, "order-1", PAUSE), liftedAt: 5 };
      const unread = { id: "order-2", scope: ON_SHOP, since: 5, kind: "unreadable" };
      expect(await readOrdersIn(store, ON_SHOP)).toStrictEqual([first, unread]);

      await tellOwnerIn(store, "order-2", 6);
      await liftIn(store, "order-2", 7);
      await recordOrdersIn(store, newOrder(ON_SHOP, "order-3", PAUSE));
      expect(await readOrdersIn(store, ON_SHOP)).toStrictEqual([
        first,
        { ...unread, ownerToldAt: 6, liftedAt: 7 },
        newOrder(ON_SHOP, "order-3", PAUSE),
      ]);
      await store.close();
    });

    it("finds the same orders after a process starts again, and goes on from them", async () => {
      const before = await open();
      await recordOrdersIn(
        before,
        newOrder(ON_INSTALLATION, "order-1", PAUSE),
        newOrder(ON_SHOP, "order-2", drainNaming("sell-books")),
      );
      await liftIn(before, "order-1", 6);
      await tellOwnerIn(before, "order-2", 7);

      const store = await again(before);
      const lifted = { ...newOrder(ON_INSTALLATION, "order-1", PAUSE), liftedAt: 6 };
      const told = { ...newOrder(ON_SHOP, "order-2", drainNaming("sell-books")), ownerToldAt: 7 };
      expect(await readOrdersIn(store, ON_INSTALLATION)).toEqual([lifted]);
      expect(await readOrdersIn(store, ON_SHOP)).toEqual([told]);

      await recordOrdersIn(
        store,
        newOrder(ON_INSTALLATION, "order-3", PAUSE),
        newOrder(ON_SHOP, "order-4", PAUSE),
      );
      expect(await readOrdersIn(store, ON_INSTALLATION)).toEqual([
        lifted,
        newOrder(ON_INSTALLATION, "order-3", PAUSE),
      ]);
      expect(await readOrdersIn(store, ON_SHOP)).toEqual([told]);
      await store.close();
    });
  });
}
