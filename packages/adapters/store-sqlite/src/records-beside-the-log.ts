import type { DatabaseSync } from "node:sqlite";
import type { CheckOnTrunkKeeper, KeeperOfWhatOwnerAsked } from "@boros/application";
import { keepChecksOnTrunksIn } from "./checks-on-trunks.ts";
import { keepInterviewsIn } from "./interviews.ts";
import { keepOrdersToHoldBackIn } from "./orders-to-hold-back.ts";

export type KeeperOfRecordsBesideTheLog = CheckOnTrunkKeeper & KeeperOfWhatOwnerAsked;

export function keepRecordsBesideTheLogIn(db: DatabaseSync): KeeperOfRecordsBesideTheLog {
  return { ...keepChecksOnTrunksIn(db), ...keepOrdersToHoldBackIn(db), ...keepInterviewsIn(db) };
}
