import { describe, expect, it } from "vitest";
import { CursorSchema } from "../log/cursor.ts";
import { PLACE_BEFORE_FIRST_NOTIFICATION, type PlaceOfNotification } from "../notifications/notification.ts";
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

const readAfterIn = (store: WorkStore, after: PlaceOfNotification, limit = 100, origin = SHOP_OF_ACME) =>
  store.transaction((tx) => tx.notificationsAfter(origin, after, limit));
const removeIn = (store: WorkStore, ids: readonly string[], origin: Origin = SHOP_OF_ACME) =>
  store.transaction((tx) => tx.removeNotifications(origin, ids.map(notificationId)));
const progressIn = (store: WorkStore, origin: Origin = SHOP_OF_ACME) =>
  store.transaction((tx) => tx.progressOfNotifications(origin));

const NOWHERE = Number.NaN;
const FIVE = ["one", "two", "three", "four", "five"];

export function describePagesOfNotifications(
  name: string,
  open: () => Awaitable<WorkStore>,
  again: (store: WorkStore) => Awaitable<WorkStore>,
): void {
  describe(`${name}, as what gives the notifications by pages and to who follows them`, () => {
    it("gives the newest first, page after page from the place of the last one given, and each once", async () => {
      const store = await open();
      await recordNotificationsIn(store, ...FIVE.map((id) => newNotification(id)));
      const first = await readNewestIn(store, SHOP_OF_ACME, { limit: 2 });
      expect(first.map(({ notification }) => notification.id)).toEqual(["five", "four"]);
      const second = await readNewestIn(store, SHOP_OF_ACME, { limit: 2, before: first.at(-1)?.place });
      expect(second.map(({ notification }) => notification.id)).toEqual(["three", "two"]);
      await recordNotificationsIn(store, newNotification("six"));
      const before = second.at(-1)?.place;
      expect(await idsOfNewestIn(store, SHOP_OF_ACME, { limit: 2, before })).toEqual(["one"]);
      expect(await idsOfNewestIn(store, SHOP_OF_ACME, { limit: 0 })).toEqual([]);
      await store.close();
    });

    it("gives a page of one kind, of the read, of the unread, and of both choices at once", async () => {
      const store = await open();
      await recordNotificationsIn(
        store,
        newNotification("parked-read"),
        newNotification("digest-read", { kind: "digest" }),
        newNotification("parked"),
        newNotification("digest", { kind: "digest" }),
      );
      await store.transaction(async (tx) => {
        for (const id of ["parked-read", "digest-read"])
          await tx.markNotificationRead(SHOP_OF_ACME, notificationId(id), instantOfMs(0));
      });
      const page = (choice: { kind?: "parked" | "digest" | "decision"; isRead?: boolean }) =>
        idsOfNewestIn(store, SHOP_OF_ACME, { limit: 9, ...choice });
      expect(await page({ kind: "parked" })).toEqual(["parked", "parked-read"]);
      expect(await page({ kind: "decision" })).toEqual([]);
      expect(await page({ isRead: true })).toEqual(["digest-read", "parked-read"]);
      expect(await page({ isRead: false })).toEqual(["digest", "parked"]);
      expect(await page({ kind: "digest", isRead: false })).toEqual(["digest"]);
      await store.close();
    });

    it("gives nothing of another project or of another organization", async () => {
      const store = await open();
      await recordNotificationsIn(
        store,
        newNotification("of-shop"),
        newNotification("of-blog", BLOG_OF_ACME),
        newNotification("of-rival", SHOP_OF_RIVAL),
      );
      for (const [origin, id] of [
        [SHOP_OF_ACME, "of-shop"],
        [BLOG_OF_ACME, "of-blog"],
        [SHOP_OF_RIVAL, "of-rival"],
      ] as const) {
        expect(await idsOfNewestIn(store, origin)).toEqual([id]);
        const after = await readAfterIn(store, PLACE_BEFORE_FIRST_NOTIFICATION, 9, origin);
        expect(after.map(({ notification }) => notification.id)).toEqual([id]);
      }
      await store.close();
    });

    it("removes the ones it is given and no other, again when asked again, and frees their keys", async () => {
      const store = await open();
      await recordNotificationsIn(store, ...["one", "two", "three"].map((id) => newNotification(id)));
      await removeIn(store, ["one", "three", "nowhere"]);
      await removeIn(store, ["one", "three", "nowhere"]);
      await removeIn(store, []);
      expect(await idsOfNewestIn(store)).toEqual(["two"]);
      await recordNotificationsIn(store, newNotification("later", { key: "key-of-one" }));
      expect(await idsOfNewestIn(store)).toEqual(["later", "two"]);
      await store.close();
    });

    it("removes no digest that another project asks to remove", async () => {
      const store = await open();
      await recordNotificationsIn(store, newNotification("of-day", { kind: "digest" }));
      for (const origin of [BLOG_OF_ACME, SHOP_OF_RIVAL]) await removeIn(store, ["of-day"], origin);
      expect(await idsOfNewestIn(store)).toEqual(["of-day"]);
      await store.close();
    });

    it("gives the ones recorded after a place, the oldest first and at most as many as asked", async () => {
      const store = await open();
      expect(await readAfterIn(store, PLACE_BEFORE_FIRST_NOTIFICATION)).toEqual([]);
      await recordNotificationsIn(store, ...FIVE.map((id) => newNotification(id)));
      const [first, second, ...others] = await readAfterIn(store, PLACE_BEFORE_FIRST_NOTIFICATION, 2);
      expect([first, second].map((placed) => placed?.notification.id)).toEqual(["one", "two"]);
      expect(others).toEqual([]);
      expect(first?.place).toBeGreaterThan(PLACE_BEFORE_FIRST_NOTIFICATION);
      expect(second?.place).toBeGreaterThan(first?.place ?? NOWHERE);
      const rest = await readAfterIn(store, second?.place ?? PLACE_BEFORE_FIRST_NOTIFICATION);
      expect(rest.map(({ notification }) => notification.id)).toEqual(["three", "four", "five"]);
      expect(rest.toReversed()).toEqual((await readNewestIn(store)).slice(0, 3));
      await store.close();
    });

    it("fills a page past the ones that cannot be read, so that a short page is the last", async () => {
      const store = await open();
      const spoiled = ["two", "three"].map((id) => spoilNotification(newNotification(id)));
      await recordNotificationsIn(store, newNotification("one"), ...spoiled, newNotification("four"));
      expect(await idsOfNewestIn(store, SHOP_OF_ACME, { limit: 2 })).toEqual(["four", "one"]);
      const after = await readAfterIn(store, PLACE_BEFORE_FIRST_NOTIFICATION, 2);
      expect(after.map(({ notification }) => notification.id)).toEqual(["one", "four"]);
      await store.close();
    });

    it("never gives a place again, also once the newest was removed and a process started again", async () => {
      const before = await open();
      await recordNotificationsIn(before, newNotification("one"), newNotification("two"));
      const [newest] = await readNewestIn(before);
      const removed = ["one", "two"].map(notificationId);
      await before.transaction((tx) => tx.removeNotifications(SHOP_OF_ACME, removed));

      const store = await again(before);
      await recordNotificationsIn(store, newNotification("three"));
      const [later] = await readNewestIn(store);
      expect(later?.place).toBeGreaterThan(newest?.place ?? NOWHERE);
      expect(await readAfterIn(store, newest?.place ?? PLACE_BEFORE_FIRST_NOTIFICATION)).toEqual([later]);
      await store.close();
    });

    it("keeps for each project how far the log was looked at and until when the last digest went, each apart, also once a process starts again", async () => {
      const before = await open();
      expect(await progressIn(before)).toStrictEqual({});
      const lookedUpTo = (origin: Origin, cursor: number) =>
        before.transaction((tx) => tx.keepHowFarLogWasLookedAt(origin, CursorSchema.parse(cursor)));
      const digestUntil = (origin: Origin, ms: number) =>
        before.transaction((tx) => tx.keepEndOfLastDigest(origin, instantOfMs(ms)));
      await lookedUpTo(SHOP_OF_ACME, 0);
      expect(await progressIn(before)).toStrictEqual({ logLookedAtUpTo: 0 });
      await digestUntil(SHOP_OF_ACME, 0);
      expect(await progressIn(before)).toStrictEqual({ logLookedAtUpTo: 0, lastDigestUntil: 0 });
      await lookedUpTo(SHOP_OF_ACME, 4);
      await lookedUpTo(SHOP_OF_ACME, 4);
      await digestUntil(BLOG_OF_ACME, 8);
      await digestUntil(BLOG_OF_ACME, 9);

      const store = await again(before);
      expect(await progressIn(store)).toStrictEqual({ logLookedAtUpTo: 4, lastDigestUntil: 0 });
      expect(await progressIn(store, BLOG_OF_ACME)).toStrictEqual({ lastDigestUntil: 9 });
      expect(await progressIn(store, SHOP_OF_RIVAL)).toStrictEqual({});
      await store.close();
    });
  });
}
