import type { KeeperOfRecordsOfProject } from "../queue/records-of-project.ts";
import type { NotificationKeeper } from "./notification.ts";

export type KeeperOfRecordsAndNotifications = KeeperOfRecordsOfProject & NotificationKeeper;
