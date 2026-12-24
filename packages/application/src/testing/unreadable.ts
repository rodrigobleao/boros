import {
  EventIdSchema,
  SequenceSchema,
  type StreamEvent,
  StreamEventSchema,
  type StreamId,
} from "@boros/kernel";
import type { WorkStore } from "../ports.ts";
import { zodSays } from "./zod-says.ts";

/**
 * An event that no program reads: its detail is one character longer than a detail may be. It is
 * what a stream was parked with, before a command was held to the schemas, when a review that did
 * not converge had a long first problem.
 */
export const TOO_LONG: StreamEvent = {
  type: "StreamParked",
  reason: "review_not_converging",
  detail: "x".repeat(501),
};

/** What a store says of that event, after which event it is and of which stream. */
export const WHY_TOO_LONG = `Its body, which says it is a StreamParked, is refused: detail: ${zodSays(StreamEventSchema, TOO_LONG, "detail")}`;

/**
 * Writes an event that cannot be read at the end of the log of a stream, past the application, the
 * way an earlier program could. The stream has to have an event already: the new one is of the
 * same request. A store takes the stream for open from then on, as for any event.
 */
export async function spoil(store: WorkStore, stream: StreamId, body: StreamEvent = TOO_LONG): Promise<void> {
  await store.transaction(async (tx) => {
    // Every case that spoils a stream does so once, so the events of the stream are still read here.
    const history = await tx.eventsOf(stream);
    const last = history.at(-1);
    if (!last) throw new Error(`The stream ${stream} has no event to follow.`);
    const sequence = SequenceSchema.parse(history.length + 1);
    const meta = { ...last.meta, id: EventIdSchema.parse(`spoiled-${stream}-${sequence}`), sequence };
    await tx.append([{ meta, body }]);
  });
}
