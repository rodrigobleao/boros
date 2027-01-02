import type { DatabaseSync } from "node:sqlite";
import {
  type Cursor,
  CursorSchema,
  type NotificationAsStored,
  type NotificationId,
  NotificationIdSchema,
  type NotificationKeeper,
  type Origin,
  type PlacedNotification,
  PlaceOfNotificationSchema,
  type ProgressOfNotifications,
  readNotification,
  type WhetherNotificationIsKnown,
} from "@boros/application";
import { type Instant, InstantSchema } from "@boros/kernel";
import { z } from "zod";
import { jsonIn } from "./rows.ts";

const KEPT_OF_PROJECT = "organization = ? and project = ? and body is not null";
const COLUMNS = "position, id, organization, project, kind, key, read_at, settled_at, body";

const NotificationRowSchema = z.object({
  position: PlaceOfNotificationSchema,
  id: z.string(),
  organization: z.string(),
  project: z.string(),
  kind: z.string(),
  key: z.string(),
  read_at: InstantSchema.nullable(),
  settled_at: InstantSchema.nullable(),
  body: z.string(),
});
const NotSettledRowSchema = z.object({ id: NotificationIdSchema, key: z.string() });
const ProgressRowSchema = z.object({
  log_looked_at_up_to: CursorSchema.nullable(),
  last_digest_until: InstantSchema.nullable(),
});

function readNotificationRow(row: unknown): NotificationAsStored {
  const {
    position: place,
    read_at: readAt,
    settled_at: settledAt,
    body,
    ...named
  } = NotificationRowSchema.parse(row);
  const read = readAt === null ? {} : { readAt };
  const settled = settledAt === null ? {} : { settledAt };
  return { place, ...named, ...read, ...settled, body: jsonIn(body) };
}

function readFirstNotifications(rows: Iterable<unknown>, limit: number): PlacedNotification[] {
  const first: PlacedNotification[] = [];
  for (const row of rows) {
    if (first.length >= limit) break;
    first.push(...readNotification(readNotificationRow(row)));
  }
  return first;
}

function readProgressRow(row: unknown): ProgressOfNotifications {
  const { log_looked_at_up_to: logLookedAtUpTo, last_digest_until: lastDigestUntil } =
    ProgressRowSchema.parse(row);
  return {
    ...(logLookedAtUpTo === null ? {} : { logLookedAtUpTo }),
    ...(lastDigestUntil === null ? {} : { lastDigestUntil }),
  };
}

type KeeperOfProgress = Pick<
  NotificationKeeper,
  "keepHowFarLogWasLookedAt" | "keepEndOfLastDigest" | "progressOfNotifications"
>;
type KeeperOfInstants = Pick<
  NotificationKeeper,
  "settleNotification" | "markNotificationRead" | "markEveryNotificationRead"
>;
type KeeperOfRows = Pick<NotificationKeeper, "recordNotification" | "removeNotifications">;
type ReaderOfNotifications = Omit<
  NotificationKeeper,
  keyof KeeperOfProgress | keyof KeeperOfInstants | keyof KeeperOfRows
>;

function keepRowsOfNotificationsIn(db: DatabaseSync): KeeperOfRows {
  return {
    recordNotification: ({ id, organization, project, kind, key, at, title, text, about }) => {
      db.prepare(
        "insert into notifications (id, organization, project, kind, key, body) values (?, ?, ?, ?, ?, ?) on conflict do nothing",
      ).run(id, organization, project, kind, key, JSON.stringify({ at, title, text, about }));
    },
    removeNotifications: ({ organization, project }, ids) => {
      const emptyDigest = db.prepare(
        "update notifications set body = null where organization = ? and project = ? and id = ? and kind = 'digest'",
      );
      const remove = db.prepare(
        "delete from notifications where organization = ? and project = ? and id = ? and kind <> 'digest'",
      );
      for (const id of ids) {
        emptyDigest.run(organization, project, id);
        remove.run(organization, project, id);
      }
    },
  };
}

function keepInstantsOfNotificationsIn(db: DatabaseSync): KeeperOfInstants {
  const keepFirstInstant = (
    column: "read_at" | "settled_at",
    { organization, project }: Origin,
    id: NotificationId,
    instant: Instant,
  ): WhetherNotificationIsKnown => {
    const { changes } = db
      .prepare(
        `update notifications set ${column} = coalesce(${column}, ?) where ${KEPT_OF_PROJECT} and id = ?`,
      )
      .run(instant, organization, project, id);
    return changes === 0 ? "unknown" : "known";
  };
  return {
    settleNotification: (origin, id, settledAt) => keepFirstInstant("settled_at", origin, id, settledAt),
    markNotificationRead: (origin, id, readAt) => keepFirstInstant("read_at", origin, id, readAt),
    markEveryNotificationRead: ({ organization, project }, readAt) => {
      db.prepare(
        "update notifications set read_at = ? where organization = ? and project = ? and read_at is null",
      ).run(readAt, organization, project);
    },
  };
}

function readNotificationsIn(db: DatabaseSync): ReaderOfNotifications {
  const selectKept = (condition: string, order: "position" | "position desc") =>
    db.prepare(
      `select ${COLUMNS} from notifications where ${KEPT_OF_PROJECT} and ${condition} order by ${order}`,
    );
  return {
    newestNotifications: ({ organization, project }, { limit, before, kind, isRead }) => {
      const read = isRead === undefined ? null : String(isRead);
      const rows = selectKept(
        "position < coalesce(?, position + 1) and kind = coalesce(?, kind) and coalesce(? = iif(read_at is null, 'false', 'true'), true)",
        "position desc",
      ).iterate(organization, project, before ?? null, kind ?? null, read);
      return readFirstNotifications(rows, limit);
    },
    notificationsAfter: ({ organization, project }, after, limit) =>
      readFirstNotifications(
        selectKept("position > ?", "position").iterate(organization, project, after),
        limit,
      ),
    countUnreadNotifications: ({ organization, project }) =>
      selectKept("read_at is null", "position")
        .all(organization, project)
        .flatMap((row) => readNotification(readNotificationRow(row))).length,
    notificationsNotSettled: ({ organization, project }) =>
      selectKept("settled_at is null and kind <> 'digest'", "position")
        .all(organization, project)
        .map((row) => NotSettledRowSchema.parse(row)),
  };
}

function keepProgressOfNotificationsIn(db: DatabaseSync): KeeperOfProgress {
  const replaceProgress = (
    column: "log_looked_at_up_to" | "last_digest_until",
    { organization, project }: Origin,
    reached: Cursor | Instant,
  ) => {
    db.prepare(
      `insert into progress_of_notifications (organization, project, ${column}) values (?, ?, ?) on conflict do update set ${column} = excluded.${column}`,
    ).run(organization, project, reached);
  };
  return {
    keepHowFarLogWasLookedAt: (origin, upTo) => replaceProgress("log_looked_at_up_to", origin, upTo),
    keepEndOfLastDigest: (origin, until) => replaceProgress("last_digest_until", origin, until),
    progressOfNotifications: ({ organization, project }) => {
      const row = db
        .prepare(
          "select log_looked_at_up_to, last_digest_until from progress_of_notifications where organization = ? and project = ?",
        )
        .get(organization, project);
      return row === undefined ? {} : readProgressRow(row);
    },
  };
}

export function keepNotificationsIn(db: DatabaseSync): NotificationKeeper {
  return {
    ...keepRowsOfNotificationsIn(db),
    ...keepInstantsOfNotificationsIn(db),
    ...readNotificationsIn(db),
    ...keepProgressOfNotificationsIn(db),
  };
}
