import type { DatabaseSync } from "node:sqlite";
import type {
  CheckOnTrunkKeeper,
  InterviewKeeper,
  OrderToHoldBackKeeper,
  PlacesKeeper,
} from "@boros/application";
import { keepChecksOnTrunksIn } from "./checks-on-trunks.ts";
import { keepFactsOfPlacesIn } from "./facts-of-places.ts";
import { keepInterviewsIn } from "./interviews.ts";
import { keepOrdersToHoldBackIn } from "./orders-to-hold-back.ts";

export type KeeperOfRecordsBesideTheLog = CheckOnTrunkKeeper &
  OrderToHoldBackKeeper &
  PlacesKeeper &
  InterviewKeeper;

export function keepRecordsBesideTheLogIn(db: DatabaseSync): KeeperOfRecordsBesideTheLog {
  return {
    ...keepChecksOnTrunksIn(db),
    ...keepOrdersToHoldBackIn(db),
    ...keepFactsOfPlacesIn(db),
    ...keepInterviewsIn(db),
  };
}
