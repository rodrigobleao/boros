import { CommitIdSchema, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { START_OF_LOG } from "../log/cursor.ts";
import { type NewNotification, PLACE_BEFORE_FIRST_NOTIFICATION } from "../notifications/notification.ts";
import type { Awaitable, Origin, WorkStore } from "../ports.ts";
import {
  idsOfNewestIn,
  newNotification,
  notificationId,
  readNewestIn,
  recordNotificationsIn,
  spoilNotification,
} from "./notifications.ts";
import { BLOG_OF_ACME, instantOfMs, SHOP_OF_ACME, SHOP_OF_RIVAL } from "./orders-to-hold-back.ts";
import { describePagesOfNotifications } from "./store-notifications-pages-contract.ts";

const ONE_OF_EACH_KIND: readonly NewNotification[] = [
  newNotification("of-authorization", {
    kind: "authorization",
    about: [
      { kind: "stream", stream: StreamIdSchema.parse("sell-books") },
      { kind: "commit", commit: CommitIdSchema.parse("a".repeat(40)) },
    ],
  }),
  newNotification("of-parked", { kind: "parked" }),
  newNotification("of-decision", {
    kind: "decision",
    about: [
      { kind: "issue", number: 7, page: "https://forge.test/issues/7" },
      { kind: "issue", number: 8 },
    ],
  }),
  newNotification("of-update", { kind: "update_refused" }),
  newNotification("of-queue", { kind: "queue_stopped" }),
  newNotification("of-day", { kind: "digest" }),
];

const settleIn = (store: WorkStore, id: string, ms: number, origin: Origin = SHOP_OF_ACME) =>
  store.transaction((tx) => tx.settleNotification(origin, notificationId(id), instantOfMs(ms)));
const markReadIn = (store: WorkStore, id: string, ms: number, origin: Origin = SHOP_OF_ACME) =>
  store.transaction((tx) => tx.markNotificationRead(origin, notificationId(id), instantOfMs(ms)));
const markEveryReadIn = (store: WorkStore, ms: number, origin: Origin = SHOP_OF_ACME) =>
  store.transaction((tx) => tx.markEveryNotificationRead(origin, instantOfMs(ms)));
const removeIn = (store: WorkStore, ids: readonly string[], origin: Origin = SHOP_OF_ACME) =>
  store.transaction((tx) => tx.removeNotifications(origin, ids.map(notificationId)));
const notSettledIn = (store: WorkStore, origin: Origin = SHOP_OF_ACME) =>
  store.transaction((tx) => tx.notificationsNotSettled(origin));
const countUnreadIn = (store: WorkStore, origin: Origin = SHOP_OF_ACME) =>
  store.transaction((tx) => tx.countUnreadNotifications(origin));

async function livesIn(store: WorkStore, origin: Origin = SHOP_OF_ACME) {
  const newest = await readNewestIn(store, origin);
  return newest.map(({ notification: { id, readAt, settledAt } }) => ({ id, readAt, settledAt }));
}

export function describeNotifications(
  name: string,
  open: () => Awaitable<WorkStore>,
  again: (store: WorkStore) => Awaitable<WorkStore>,
): void {
  describe(`${name}, as the keeper of the notifications`, () => {
    it("gives one of each kind back whole, with neither instant while it is not read and not settled", async () => {
      const store = await open();
      await recordNotificationsIn(store, ...ONE_OF_EACH_KIND);
      const read = await readNewestIn(store);
      expect(read.map(({ notification }) => notification)).toStrictEqual(ONE_OF_EACH_KIND.toReversed());
      await store.close();
    });

    it("records no second one of a key while the first is not settled, and one more once it is", async () => {
      const store = await open();
      const sameKey = (id: string) => newNotification(id, { key: "stop-1", kind: "queue_stopped" });
      await recordNotificationsIn(store, sameKey("first"), sameKey("second"));
      await recordNotificationsIn(store, newNotification("of-other-kind", { key: "stop-1" }));
      await markReadIn(store, "first", 6);
      await recordNotificationsIn(store, sameKey("second"));
      expect(await idsOfNewestIn(store)).toEqual(["first"]);

      await settleIn(store, "first", 7);
      await recordNotificationsIn(store, sameKey("second"), sameKey("third"));
      expect(await livesIn(store)).toEqual([
        { id: "second", readAt: undefined, settledAt: undefined },
        { id: "first", readAt: 6, settledAt: 7 },
      ]);
      await store.close();
    });

    it("holds a key for its own project alone", async () => {
      const store = await open();
      const origins = [SHOP_OF_ACME, BLOG_OF_ACME, SHOP_OF_RIVAL];
      for (const [index, origin] of origins.entries())
        await recordNotificationsIn(store, newNotification(`one-${index}`, { ...origin, key: "same" }));
      for (const [index, origin] of origins.entries())
        expect(await idsOfNewestIn(store, origin)).toEqual([`one-${index}`]);
      await store.close();
    });

    it("records nothing under an id that is taken, also by another project and once that one is settled", async () => {
      const store = await open();
      await recordNotificationsIn(store, newNotification("one"));
      await settleIn(store, "one", 6);
      await recordNotificationsIn(
        store,
        newNotification("one", { title: "Another", key: "another" }),
        newNotification("one", { ...BLOG_OF_ACME, key: "another" }),
      );
      const [kept, ...others] = await readNewestIn(store);
      expect(kept?.notification).toStrictEqual({ ...newNotification("one"), settledAt: 6 });
      expect(others).toEqual([]);
      expect(await readNewestIn(store, BLOG_OF_ACME)).toEqual([]);
      await store.close();
    });

    it("records a digest once for its key, also once it was settled, was removed and a process started again", async () => {
      const before = await open();
      const digest = (id: string, key = "2026-12-31") => newNotification(id, { kind: "digest", key });
      await recordNotificationsIn(before, digest("first"), digest("second"));
      await settleIn(before, "first", 6);
      await recordNotificationsIn(before, digest("second"));
      expect(await idsOfNewestIn(before)).toEqual(["first"]);

      await removeIn(before, ["first"]);
      await removeIn(before, ["first"]);
      const store = await again(before);
      await recordNotificationsIn(store, digest("second"), digest("first", "2027-01-01"));
      expect(await readNewestIn(store)).toEqual([]);
      expect(await countUnreadIn(store)).toBe(0);
      expect(
        await store.transaction((tx) =>
          tx.notificationsAfter(SHOP_OF_ACME, PLACE_BEFORE_FIRST_NOTIFICATION, 9),
        ),
      ).toEqual([]);
      expect([await settleIn(store, "first", 7), await markReadIn(store, "first", 7)]).toEqual([
        "unknown",
        "unknown",
      ]);
      await recordNotificationsIn(store, digest("next", "2027-01-01"));
      expect(await idsOfNewestIn(store)).toEqual(["next"]);
      await store.close();
    });

    it("settles and marks the one it is told, and keeps the first instant when asked again", async () => {
      const store = await open();
      await recordNotificationsIn(store, newNotification("one"), newNotification("two"));
      expect([await settleIn(store, "one", 6), await settleIn(store, "one", 8)]).toEqual(["known", "known"]);
      expect([await markReadIn(store, "one", 7), await markReadIn(store, "one", 9)]).toEqual([
        "known",
        "known",
      ]);
      expect(await livesIn(store)).toEqual([
        { id: "two", readAt: undefined, settledAt: undefined },
        { id: "one", readAt: 7, settledAt: 6 },
      ]);
      await store.close();
    });

    it("says of an id that it does not know, or that another project has, that it is unknown, and changes nothing", async () => {
      const store = await open();
      await recordNotificationsIn(store, newNotification("one"));
      for (const [id, origin] of [
        ["nowhere", SHOP_OF_ACME],
        ["one", BLOG_OF_ACME],
        ["one", SHOP_OF_RIVAL],
      ] as const) {
        expect(await settleIn(store, id, 6, origin)).toBe("unknown");
        expect(await markReadIn(store, id, 6, origin)).toBe("unknown");
        await removeIn(store, [id], origin);
      }
      expect(await livesIn(store)).toEqual([{ id: "one", readAt: undefined, settledAt: undefined }]);
      await store.close();
    });

    it("marks every one of a project as read, keeps the instant of those that were, and touches no other project", async () => {
      const store = await open();
      await recordNotificationsIn(
        store,
        newNotification("one"),
        newNotification("two"),
        newNotification("of-blog", BLOG_OF_ACME),
        newNotification("of-rival", SHOP_OF_RIVAL),
      );
      await markReadIn(store, "one", 6);
      await markEveryReadIn(store, 7);
      await markEveryReadIn(store, 8);
      expect(await livesIn(store)).toEqual([
        { id: "two", readAt: 7, settledAt: undefined },
        { id: "one", readAt: 6, settledAt: undefined },
      ]);
      expect(await countUnreadIn(store, BLOG_OF_ACME)).toBe(1);
      expect(await countUnreadIn(store, SHOP_OF_RIVAL)).toBe(1);
      await store.close();
    });

    it("counts the unread of a project", async () => {
      const store = await open();
      expect(await countUnreadIn(store)).toBe(0);
      await recordNotificationsIn(store, newNotification("one"), newNotification("two"));
      await settleIn(store, "one", 6);
      expect(await countUnreadIn(store)).toBe(2);
      await markReadIn(store, "one", 6);
      expect(await countUnreadIn(store)).toBe(1);
      expect(await countUnreadIn(store, BLOG_OF_ACME)).toBe(0);
      await store.close();
    });

    it("gives the id and the key of each that is not settled, read or not, the oldest first, and of no digest", async () => {
      const store = await open();
      await recordNotificationsIn(
        store,
        ...["one", "two", "three"].map((id) => newNotification(id)),
        newNotification("of-day", { kind: "digest" }),
        newNotification("of-blog", BLOG_OF_ACME),
        newNotification("of-rival", SHOP_OF_RIVAL),
      );
      await settleIn(store, "two", 6);
      await markReadIn(store, "one", 6);
      expect(await notSettledIn(store)).toStrictEqual([
        { id: "one", key: "key-of-one" },
        { id: "three", key: "key-of-three" },
      ]);
      await store.close();
    });

    it("leaves out one that cannot be read, gives the others, and still settles it, which frees its key", async () => {
      const store = await open();
      const spoiled = newNotification("spoiled", { key: "stop-1" });
      await recordNotificationsIn(
        store,
        newNotification("one"),
        spoilNotification(spoiled),
        newNotification("two"),
        newNotification("in-its-place", { key: "stop-1" }),
      );
      expect(await idsOfNewestIn(store)).toEqual(["two", "one"]);
      expect(await countUnreadIn(store)).toBe(2);
      expect(await notSettledIn(store)).toEqual([
        { id: "one", key: "key-of-one" },
        { id: "spoiled", key: "stop-1" },
        { id: "two", key: "key-of-two" },
      ]);

      expect(await settleIn(store, "spoiled", 6)).toBe("known");
      await recordNotificationsIn(store, newNotification("in-its-place", { key: "stop-1" }));
      expect(await idsOfNewestIn(store)).toEqual(["in-its-place", "two", "one"]);
      await store.close();
    });

    it("changes nothing in a transaction that fails halfway, which read what it had written", async () => {
      const store = await open();
      await recordNotificationsIn(store, newNotification("one"), newNotification("two"));
      const cut = new Error("The process died after the notifications were written.");
      const failing = store.transaction(async (tx) => {
        await tx.settleNotification(SHOP_OF_ACME, notificationId("one"), instantOfMs(6));
        await tx.markEveryNotificationRead(SHOP_OF_ACME, instantOfMs(6));
        await tx.removeNotifications(SHOP_OF_ACME, [notificationId("two")]);
        await tx.recordNotification(newNotification("three"));
        await tx.keepHowFarLogWasLookedAt(SHOP_OF_ACME, START_OF_LOG);
        await tx.keepEndOfLastDigest(SHOP_OF_ACME, instantOfMs(6));
        expect(await tx.countUnreadNotifications(SHOP_OF_ACME)).toBe(1);
        throw cut;
      });
      await expect(failing).rejects.toThrow(cut);
      expect(await livesIn(store)).toEqual([
        { id: "two", readAt: undefined, settledAt: undefined },
        { id: "one", readAt: undefined, settledAt: undefined },
      ]);
      expect(await store.transaction((tx) => tx.progressOfNotifications(SHOP_OF_ACME))).toEqual({});
      await store.close();
    });

    it("finds the same ones after a process starts again, with their instants, and holds their keys", async () => {
      const before = await open();
      await recordNotificationsIn(before, newNotification("one"), newNotification("two"));
      await settleIn(before, "one", 6);
      await markReadIn(before, "one", 7);
      const kept = await readNewestIn(before);

      const store = await again(before);
      expect(await readNewestIn(store)).toStrictEqual(kept);
      await recordNotificationsIn(
        store,
        newNotification("three", { key: "key-of-two" }),
        newNotification("four", { key: "key-of-one" }),
      );
      expect(await idsOfNewestIn(store)).toEqual(["four", "two", "one"]);
      await store.close();
    });
  });

  describePagesOfNotifications(name, open, again);
}
