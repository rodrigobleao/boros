import { type DrainEndedNotice, DrainEndedNoticeSchema } from "../orders/drain-notice.ts";
import { type QueueStopNotice, QueueStopNoticeSchema } from "../queue/queue-stop-notice.ts";
import { type Notice, NoticeSchema } from "../reports/notice.ts";

/** The notice of a merged stream of the project `shop`, for a target that takes any stream. */
export const MERGED_NOTICE: Notice = NoticeSchema.parse({
  id: "effect-1",
  organization: "acme",
  project: "shop",
  stream: "books",
  ending: "merged",
  intent: "Sell books.",
  commit: "a".repeat(40),
  sessions: 2,
  usage: {
    inputTokens: 10,
    cacheWriteTokens: 0,
    cacheReadTokens: 0,
    outputTokens: 5,
    costMicroUsd: 100,
    durationMs: 9,
    turns: 2,
  },
  at: 1_766_000_000_000,
});

/** The notice of a parked stream of the project `shop`, with no commit, for a target that takes any stream. */
export const PARKED_NOTICE: Notice = NoticeSchema.parse({
  id: "effect-2",
  organization: "acme",
  project: "shop",
  stream: "maps",
  ending: "parked",
  reason: "attempts_exhausted",
  detail: "The tests failed three times.",
  sessions: 1,
  usage: {
    inputTokens: 3,
    cacheWriteTokens: 0,
    cacheReadTokens: 0,
    outputTokens: 1,
    costMicroUsd: 7,
    durationMs: 4,
    turns: 1,
  },
  at: 1_766_000_000_500,
});

export const QUEUE_STOP_NOTICE: QueueStopNotice = QueueStopNoticeSchema.parse({
  kind: "queue_stopped",
  id: "stop-1",
  organization: "acme",
  project: "shop",
  since: 1_766_000_000_000,
  gate: "install",
  firstLines: "ended by a signal, with exit code 134\nAborted",
  streams: [
    { stream: "books", lastRun: { kind: "answered", answer: "The model of a book is in place." } },
    { stream: "maps", lastRun: { kind: "none_started" } },
  ],
});

export const DRAIN_ENDED_NOTICE: DrainEndedNotice = DrainEndedNoticeSchema.parse({
  kind: "drain_ended",
  id: "order-1",
  scope: { kind: "project", organization: "acme", project: "shop" },
  since: 1_766_000_000_000,
  endedAt: 1_766_000_600_000,
  streamsWaiting: 2,
  goOnWith: "boros go",
});
