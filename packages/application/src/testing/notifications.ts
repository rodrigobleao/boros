import { InstantSchema } from "@boros/kernel";
import {
  type NewNotification,
  NotificationIdSchema,
  type PageOfNotifications,
  type PlacedNotification,
} from "../notifications/notification.ts";
import type { Origin, WorkStore } from "../ports.ts";
import { SHOP_OF_ACME } from "./orders-to-hold-back.ts";

const WHOLE_PAGE: PageOfNotifications = { limit: 100 };

export const notificationId = (id: string) => NotificationIdSchema.parse(id);

export function newNotification(id: string, said: Partial<NewNotification> = {}): NewNotification {
  return {
    id: notificationId(id),
    ...SHOP_OF_ACME,
    kind: "parked",
    key: `key-of-${id}`,
    at: InstantSchema.parse(5),
    title: "A stream stopped",
    text: "Take it up again, or cancel it.",
    about: [],
    ...said,
  };
}

export function spoilNotification(notification: NewNotification): NewNotification {
  return Object.assign({}, notification, { at: "yesterday" });
}

export function recordNotificationsIn(
  store: WorkStore,
  ...notifications: readonly NewNotification[]
): Promise<void> {
  return store.transaction(async (tx) => {
    for (const notification of notifications) await tx.recordNotification(notification);
  });
}

export function readNewestIn(
  store: WorkStore,
  origin: Origin = SHOP_OF_ACME,
  page: PageOfNotifications = WHOLE_PAGE,
): Promise<PlacedNotification[]> {
  return store.transaction((tx) => tx.newestNotifications(origin, page));
}

export async function idsOfNewestIn(
  store: WorkStore,
  origin: Origin = SHOP_OF_ACME,
  page: PageOfNotifications = WHOLE_PAGE,
): Promise<string[]> {
  return (await readNewestIn(store, origin, page)).map(({ notification }) => notification.id);
}
