import type { Look, StoredEvent } from "@boros/application";
import {
  ActorSchema,
  CommandIdSchema,
  CommitIdSchema,
  EffectIdSchema,
  EventIdSchema,
  InstantSchema,
  OrganizationIdSchema,
  ProjectIdSchema,
  SequenceSchema,
  StreamEventSchema,
  type StreamId,
  StreamIdSchema,
} from "@boros/kernel";

/** Events as a store gives them, for the tests of what the command line makes of them. */

export const STREAM = StreamIdSchema.parse("books");

/** When the first event of a test happened, and how long after it each of the others did. */
export const FIRST_MS = 1_700_000_000_000;
export const STEP_MS = 60_000;

export const COMMIT = CommitIdSchema.parse("0123456789abcdef0123456789abcdef01234567");

/** A session that took 2,000 tokens, twelve cents, and a minute and five seconds. */
export const USAGE = {
  inputTokens: 1_000,
  cacheWriteTokens: 0,
  cacheReadTokens: 500,
  outputTokens: 500,
  costMicroUsd: 120_000,
  durationMs: 65_000,
  turns: 3,
};

/** What `USAGE` reads as at the end of a line. */
export const CONSUMED = "  (consumed 2.0k tokens, $0.12, 1m 5s)";

/** An event of a stream as the store keeps it. Each one happens a minute after the one before. */
export function stored(
  body: unknown,
  sequence: number,
  where: { stream?: StreamId; project?: string; organization?: string } = {},
): StoredEvent {
  return {
    meta: {
      id: EventIdSchema.parse(`event-${where.stream ?? STREAM}-${sequence}`),
      organization: OrganizationIdSchema.parse(where.organization ?? "acme"),
      project: ProjectIdSchema.parse(where.project ?? "shop"),
      actor: ActorSchema.parse({ kind: "person", id: "ana" }),
      stream: where.stream ?? STREAM,
      sequence: SequenceSchema.parse(sequence),
      causedBy: CommandIdSchema.parse("command-1"),
      occurredAt: InstantSchema.parse(FIRST_MS + sequence * STEP_MS),
    },
    body: StreamEventSchema.parse(body),
  };
}

/**
 * A run of a look at the project of the events, as the store keeps it: it consumed `USAGE`, at the
 * instant of the event of the same number, and opened the streams it names.
 */
export function looked(run: string, sequence: number, opened: readonly string[] = []): Look {
  return {
    run: EffectIdSchema.parse(run),
    organization: OrganizationIdSchema.parse("acme"),
    project: ProjectIdSchema.parse("shop"),
    recordedAt: InstantSchema.parse(FIRST_MS + sequence * STEP_MS),
    usage: USAGE,
    ending: "answered",
    opened: opened.map((stream) => StreamIdSchema.parse(stream)),
  };
}

/** The events of one stream, in order. */
export function listed(bodies: readonly unknown[]): StoredEvent[] {
  return bodies.map((body, index) => stored(body, index + 1));
}
