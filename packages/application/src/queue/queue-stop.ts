import {
  GateNameSchema,
  ID_MAX_CHARS,
  InstantSchema,
  MAX_GATE_DETAIL_CHARS,
  OrganizationIdSchema,
  ProjectIdSchema,
  StreamIdSchema,
} from "@boros/kernel";
import { z } from "zod";
import { CursorSchema } from "../log/cursor.ts";
import type { Awaitable, Origin } from "../ports.ts";

const QueueStopIdSchema = z.string().min(1).max(ID_MAX_CHARS).brand<"QueueStopId">();

const EndOfQueueStopSchema = z
  .object({ at: InstantSchema, cursor: CursorSchema, resumed: z.array(StreamIdSchema).readonly() })
  .readonly();
export type EndOfQueueStop = z.infer<typeof EndOfQueueStopSchema>;

export const QueueStopSchema = z
  .object({
    id: QueueStopIdSchema,
    organization: OrganizationIdSchema,
    project: ProjectIdSchema,
    gate: GateNameSchema,
    firstLines: z.string().max(MAX_GATE_DETAIL_CHARS),
    streams: z.tuple([StreamIdSchema, StreamIdSchema]).readonly(),
    since: InstantSchema,
    lastRehearsalNotPassedAt: InstantSchema.optional(),
    ownerToldAt: InstantSchema.optional(),
    lastNoticeNotTakenAt: InstantSchema.optional(),
    ownStream: StreamIdSchema.optional(),
    ended: EndOfQueueStopSchema.optional(),
  })
  .readonly();
export type QueueStop = z.infer<typeof QueueStopSchema>;

export interface QueueStopKeeper {
  recordQueueStop(stop: QueueStop): Awaitable<void>;
  replaceQueueStop(stop: QueueStop): Awaitable<void>;
  queueStopsOf(origin: Origin): Awaitable<QueueStop[]>;
}

export function isQueueStopStanding({ ended }: QueueStop): boolean {
  return ended === undefined;
}

export function isAnotherQueueStopStanding(stop: QueueStop, stopsOfProject: readonly QueueStop[]): boolean {
  return stopsOfProject.some((other) => other.id !== stop.id && isQueueStopStanding(other));
}
