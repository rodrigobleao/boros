import type { DatabaseSync } from "node:sqlite";
import type {
  CheckOnTrunkKeeper,
  EntryBatchKeeper,
  InterviewKeeper,
  NotificationKeeper,
  OrderToHoldBackKeeper,
  PlacesKeeper,
} from "@boros/application";
import { keepChecksOnTrunksIn } from "./checks-on-trunks.ts";
import { keepEntryBatchesIn } from "./entry-batches.ts";
import { keepFactsOfPlacesIn } from "./facts-of-places.ts";
import { keepInterviewsIn } from "./interviews.ts";
import { keepNotificationsIn } from "./notifications.ts";
import { keepOrdersToHoldBackIn } from "./orders-to-hold-back.ts";

export type KeeperOfRecordsBesideTheLog = CheckOnTrunkKeeper &
  EntryBatchKeeper &
  OrderToHoldBackKeeper &
  PlacesKeeper &
  InterviewKeeper &
  NotificationKeeper;

export function keepRecordsBesideTheLogIn(db: DatabaseSync): KeeperOfRecordsBesideTheLog {
  return {
    ...keepChecksOnTrunksIn(db),
    ...keepEntryBatchesIn(db),
    ...keepOrdersToHoldBackIn(db),
    ...keepFactsOfPlacesIn(db),
    ...keepInterviewsIn(db),
    ...keepNotificationsIn(db),
  };
}
