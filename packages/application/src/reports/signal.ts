import {
  CommitIdSchema,
  type Instant,
  InstantSchema,
  ParkReasonSchema,
  type StreamId,
  StreamIdSchema,
} from "@boros/kernel";
import { z } from "zod";
import { IssueAskedSchema } from "./issue-answer.ts";

const MAX_STREAMS_NAMED = 5;

const CountSchema = z.number().int().nonnegative();

const StreamsOfSignalSchema = z.object({ count: CountSchema, named: z.array(StreamIdSchema) });

const causeFields = { reason: ParkReasonSchema, firstWords: z.string() };

export const SignalSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("waited_for_person"),
    streams: StreamsOfSignalSchema,
    ...causeFields,
    waitedMs: CountSchema,
  }),
  z.object({
    kind: z.literal("parked_streams"),
    streams: StreamsOfSignalSchema,
    ...causeFields,
    times: CountSchema,
    parkedBehind: CountSchema,
  }),
  z.object({
    kind: z.literal("costly_session"),
    streams: StreamsOfSignalSchema,
    costMicroUsd: CountSchema,
    durationMs: CountSchema,
    microUsdPerMinute: CountSchema,
    usualMicroUsdPerMinute: CountSchema,
    at: InstantSchema,
  }),
  z.object({
    kind: z.literal("refused_test_file"),
    streams: StreamsOfSignalSchema,
    path: z.string(),
  }),
]);
export type Signal = z.infer<typeof SignalSchema>;
export type SignalOfKind<Kind extends Signal["kind"]> = Extract<Signal, { readonly kind: Kind }>;

export const SignalsLeftOutSchema = z.object({
  kind: z.literal(SignalSchema.options.map(({ shape }) => shape.kind.value)),
  count: CountSchema,
});
export type SignalsLeftOut = z.infer<typeof SignalsLeftOutSchema>;

const fieldsOfEveryWait = { key: z.string(), since: InstantSchema };

export const WaitingForOwnerSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("authorization"),
    ...fieldsOfEveryWait,
    stream: StreamIdSchema,
    commit: CommitIdSchema,
  }),
  z.object({
    kind: z.literal("parked"),
    ...fieldsOfEveryWait,
    stream: StreamIdSchema,
    reason: ParkReasonSchema,
  }),
  z.object({
    kind: z.literal("decision"),
    ...fieldsOfEveryWait,
    issue: IssueAskedSchema.pick({ number: true, page: true }),
  }),
  z.object({ kind: z.literal("update_refused"), ...fieldsOfEveryWait, commit: CommitIdSchema }),
  z.object({ kind: z.literal("queue_stopped"), ...fieldsOfEveryWait }),
]);
export type WaitingForOwner = z.infer<typeof WaitingForOwnerSchema>;

export type Days = { readonly since: Instant; readonly until: Instant };

export function nameFirstStreams(streams: Iterable<StreamId>): Signal["streams"] {
  const distinct = [...new Set(streams)];
  return { count: distinct.length, named: distinct.slice(0, MAX_STREAMS_NAMED) };
}
