import {
  CommitIdSchema,
  type Instant,
  InstantSchema,
  OrganizationIdSchema,
  ProjectIdSchema,
  StreamIdSchema,
} from "@boros/kernel";
import { z } from "zod";
import type { Cursor } from "../log/cursor.ts";
import type { Awaitable, Origin } from "../ports.ts";
import { IssueAskedSchema } from "../reports/issue-answer.ts";
import { WaitingForOwnerSchema } from "../reports/signal.ts";

const KIND_OF_DIGEST = "digest";

export const KindOfNotificationSchema = z.literal([
  ...WaitingForOwnerSchema.options.map(({ shape }) => shape.kind.value),
  KIND_OF_DIGEST,
]);
export type KindOfNotification = z.infer<typeof KindOfNotificationSchema>;

export const NotificationIdSchema = z.string().brand<"NotificationId">();
export type NotificationId = z.infer<typeof NotificationIdSchema>;

export const PlaceOfNotificationSchema = z.number().int().nonnegative().brand<"PlaceOfNotification">();
export type PlaceOfNotification = z.infer<typeof PlaceOfNotificationSchema>;

export const PLACE_BEFORE_FIRST_NOTIFICATION: PlaceOfNotification = PlaceOfNotificationSchema.parse(0);

const SubjectOfNotificationSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("stream"), stream: StreamIdSchema }),
  z.object({ kind: z.literal("issue"), ...IssueAskedSchema.pick({ number: true, page: true }).shape }),
  z.object({ kind: z.literal("commit"), commit: CommitIdSchema }),
]);

export const WhatIsNotifiedSchema = z.object({
  at: InstantSchema,
  title: z.string(),
  text: z.string(),
  about: z.array(SubjectOfNotificationSchema).readonly(),
});

export const NotificationSchema = z
  .object({
    id: NotificationIdSchema,
    organization: OrganizationIdSchema,
    project: ProjectIdSchema,
    kind: KindOfNotificationSchema,
    key: z.string(),
    ...WhatIsNotifiedSchema.shape,
    readAt: InstantSchema.optional(),
    settledAt: InstantSchema.optional(),
  })
  .readonly();
export type Notification = z.infer<typeof NotificationSchema>;

export type NewNotification = Omit<Notification, "readAt" | "settledAt">;

export type PlacedNotification = {
  readonly place: PlaceOfNotification;
  readonly notification: Notification;
};

export type NotificationNotSettled = Pick<Notification, "id" | "key">;

export type PageOfNotifications = {
  readonly limit: number;
  readonly before?: PlaceOfNotification | undefined;
  readonly kind?: KindOfNotification | undefined;
  readonly isRead?: boolean | undefined;
};

export type ProgressOfNotifications = {
  readonly logLookedAtUpTo?: Cursor;
  readonly lastDigestUntil?: Instant;
};

export type WhetherNotificationIsKnown = "known" | "unknown";

export interface NotificationKeeper {
  recordNotification(notification: NewNotification): Awaitable<void>;
  settleNotification(
    origin: Origin,
    id: NotificationId,
    settledAt: Instant,
  ): Awaitable<WhetherNotificationIsKnown>;
  markNotificationRead(
    origin: Origin,
    id: NotificationId,
    readAt: Instant,
  ): Awaitable<WhetherNotificationIsKnown>;
  markEveryNotificationRead(origin: Origin, readAt: Instant): Awaitable<void>;
  newestNotifications(origin: Origin, page: PageOfNotifications): Awaitable<PlacedNotification[]>;
  notificationsAfter(
    origin: Origin,
    after: PlaceOfNotification,
    limit: number,
  ): Awaitable<PlacedNotification[]>;
  countUnreadNotifications(origin: Origin): Awaitable<number>;
  notificationsNotSettled(origin: Origin): Awaitable<NotificationNotSettled[]>;
  removeNotifications(origin: Origin, ids: readonly NotificationId[]): Awaitable<void>;
  keepHowFarLogWasLookedAt(origin: Origin, upTo: Cursor): Awaitable<void>;
  keepEndOfLastDigest(origin: Origin, until: Instant): Awaitable<void>;
  progressOfNotifications(origin: Origin): Awaitable<ProgressOfNotifications>;
}

export type NotificationAsStored = {
  readonly place: PlaceOfNotification;
  readonly id: string;
  readonly organization: string;
  readonly project: string;
  readonly kind: string;
  readonly key: string;
  readonly readAt?: Instant | undefined;
  readonly settledAt?: Instant | undefined;
  readonly body: unknown;
};

export function isDigest({ kind }: Pick<NotificationAsStored, "kind">): boolean {
  return kind === KIND_OF_DIGEST;
}

export function readNotification({ place, body, ...life }: NotificationAsStored): PlacedNotification[] {
  const told = WhatIsNotifiedSchema.safeParse(body);
  const read = NotificationSchema.safeParse({ ...life, ...told.data });
  return read.success ? [{ place, notification: read.data }] : [];
}
