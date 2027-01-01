import type { CheckOnTrunkKeeper } from "../gates/remote-checks.ts";
import type { EntryBatchKeeper } from "../merge/entry-batch.ts";
import type { QueueStopKeeper } from "./queue-stop.ts";

export type KeeperOfRecordsOfProject = QueueStopKeeper & CheckOnTrunkKeeper & EntryBatchKeeper;
