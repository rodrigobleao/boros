import { type StreamId, StreamIdSchema, SummarySchema } from "@boros/kernel";
import { z } from "zod";
import { cutAgentWordsWithoutKeys } from "../agent/ask-runtime.ts";
import { logOf } from "../log/log.ts";
import type { StoredEvent, WorkTransaction } from "../ports.ts";
import { type QueueStop, QueueStopSchema } from "./queue-stop.ts";

const LastRunSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("answered"), answer: SummarySchema }),
  z.object({ kind: z.literal("none_started") }),
]);

const StreamOfQueueStopSchema = z.object({ stream: StreamIdSchema, lastRun: LastRunSchema });
export type StreamOfQueueStop = z.infer<typeof StreamOfQueueStopSchema>;

export const QueueStopNoticeSchema = QueueStopSchema.unwrap()
  .pick({ id: true, organization: true, project: true, since: true, gate: true, firstLines: true })
  .extend({
    kind: z.literal("queue_stopped"),
    streams: z.tuple([StreamOfQueueStopSchema, StreamOfQueueStopSchema]).readonly(),
  });
export type QueueStopNotice = z.infer<typeof QueueStopNoticeSchema>;

function answerOfEndedRun({ body }: StoredEvent): string | undefined {
  switch (body.type) {
    case "RunSucceeded":
      return body.summary;
    case "RunFailed":
    case "RunWithoutTurn":
    case "RunOutOfReach":
    case "RunPastLimit":
    case "RunBlockedOutside":
    case "RunPostponed":
      return body.why;
    case "RequestCalledInvalid":
      return body.work === "run" ? body.why : undefined;
    default:
      return undefined;
  }
}

function describeLastRun(history: readonly StoredEvent[]): StreamOfQueueStop["lastRun"] {
  const answer = history.map(answerOfEndedRun).findLast((each) => each !== undefined);
  if (answer === undefined) return { kind: "none_started" };
  return { kind: "answered", answer: cutAgentWordsWithoutKeys(answer) };
}

export async function writeNoticeOfQueueStop(
  tx: Pick<WorkTransaction, "eventsOf">,
  { id, organization, project, since, gate, firstLines, streams: [earlier, later] }: QueueStop,
): Promise<QueueStopNotice> {
  const describeStream = async (stream: StreamId): Promise<StreamOfQueueStop> => {
    const { history } = await logOf(tx, stream);
    return { stream, lastRun: describeLastRun(history) };
  };
  return {
    kind: "queue_stopped",
    id,
    organization,
    project,
    since,
    gate,
    firstLines,
    streams: [await describeStream(earlier), await describeStream(later)],
  };
}
