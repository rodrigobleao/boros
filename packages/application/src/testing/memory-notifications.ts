import type { Instant } from "@boros/kernel";
import {
  isDigest,
  type Notification,
  type NotificationId,
  type NotificationKeeper,
  type PlacedNotification,
  PlaceOfNotificationSchema,
  type ProgressOfNotifications,
  readNotification,
} from "../notifications/notification.ts";
import type { Origin } from "../ports.ts";
import { nameProjectWithOrganization } from "../project/origin-of-project.ts";

export type KeptNotifications = {
  readonly placesGiven: number;
  readonly placed: readonly (PlacedNotification & { readonly isRemoved: boolean })[];
  readonly progress: ReadonlyMap<string, ProgressOfNotifications>;
};

type PlacedInMemory = KeptNotifications["placed"][number];

export const NO_NOTIFICATIONS: KeptNotifications = { placesGiven: 0, placed: [], progress: new Map() };

function isOfProject({ organization, project }: Notification, origin: Origin): boolean {
  return organization === origin.organization && project === origin.project;
}

function readFromMemory({ place, notification }: PlacedInMemory): PlacedNotification[] {
  return readNotification({ ...notification, place, body: notification });
}

export function keepNotificationsIn(tables: { notifications: KeptNotifications }): NotificationKeeper {
  const listKept = (origin: Origin) =>
    tables.notifications.placed.filter(
      ({ notification, isRemoved }) => !isRemoved && isOfProject(notification, origin),
    );
  const replaceEach = (change: (placed: PlacedInMemory) => PlacedInMemory[]) => {
    tables.notifications = {
      ...tables.notifications,
      placed: tables.notifications.placed.flatMap(change),
    };
  };
  const keepFirstInstant = (
    origin: Origin,
    ids: readonly NotificationId[],
    first: Partial<Record<"readAt" | "settledAt", Instant>>,
  ) => {
    const toChange = listKept(origin).filter(({ notification }) => ids.includes(notification.id));
    replaceEach((placed) =>
      toChange.includes(placed)
        ? [{ ...placed, notification: { ...first, ...placed.notification } }]
        : [placed],
    );
    return toChange.length > 0 ? "known" : "unknown";
  };
  const keepProgress = (origin: Origin, progress: ProgressOfNotifications) => {
    const name = nameProjectWithOrganization(origin);
    const known = tables.notifications.progress;
    tables.notifications = {
      ...tables.notifications,
      progress: new Map([...known, [name, { ...known.get(name), ...progress }]]),
    };
  };
  return {
    recordNotification: (notification) => {
      const isInTheWay = ({ notification: known }: PlacedInMemory) =>
        known.id === notification.id ||
        (isOfProject(known, notification) &&
          known.key === notification.key &&
          (isDigest(known) || known.settledAt === undefined));
      if (tables.notifications.placed.some(isInTheWay)) return;
      const placesGiven = tables.notifications.placesGiven + 1;
      const place = PlaceOfNotificationSchema.parse(placesGiven);
      const placed = [...tables.notifications.placed, { place, notification, isRemoved: false }];
      tables.notifications = { ...tables.notifications, placesGiven, placed };
    },
    settleNotification: (origin, id, settledAt) => keepFirstInstant(origin, [id], { settledAt }),
    markNotificationRead: (origin, id, readAt) => keepFirstInstant(origin, [id], { readAt }),
    markEveryNotificationRead: (origin, readAt) => {
      const ids = listKept(origin).map(({ notification }) => notification.id);
      keepFirstInstant(origin, ids, { readAt });
    },
    newestNotifications: (origin, { limit, before = Number.POSITIVE_INFINITY, kind, isRead }) =>
      listKept(origin)
        .filter(({ place }) => place < before)
        .filter(({ notification }) => kind === undefined || notification.kind === kind)
        .filter(({ notification }) => isRead === undefined || (notification.readAt !== undefined) === isRead)
        .toReversed()
        .flatMap(readFromMemory)
        .slice(0, limit),
    notificationsAfter: (origin, after, limit) =>
      listKept(origin)
        .filter(({ place }) => place > after)
        .flatMap(readFromMemory)
        .slice(0, limit),
    countUnreadNotifications: (origin) =>
      listKept(origin)
        .filter(({ notification }) => notification.readAt === undefined)
        .flatMap(readFromMemory).length,
    notificationsNotSettled: (origin) =>
      listKept(origin)
        .filter(({ notification }) => !isDigest(notification) && notification.settledAt === undefined)
        .map(({ notification: { id, key } }) => ({ id, key })),
    removeNotifications: (origin, ids) => {
      const toRemove = listKept(origin).filter(({ notification }) => ids.includes(notification.id));
      replaceEach((placed) => {
        if (!toRemove.includes(placed)) return [placed];
        return isDigest(placed.notification) ? [{ ...placed, isRemoved: true }] : [];
      });
    },
    keepHowFarLogWasLookedAt: (origin, logLookedAtUpTo) => keepProgress(origin, { logLookedAtUpTo }),
    keepEndOfLastDigest: (origin, lastDigestUntil) => keepProgress(origin, { lastDigestUntil }),
    progressOfNotifications: (origin) =>
      tables.notifications.progress.get(nameProjectWithOrganization(origin)) ?? {},
  };
}
