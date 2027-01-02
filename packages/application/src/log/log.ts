import { StreamEventSchema, type StreamId, type StreamState, unreadable } from "@boros/kernel";
import { z } from "zod";
import type { StoredEvent, WorkTransaction } from "../ports.ts";
import { stateOf } from "./history.ts";
import { type SubjectOfTrouble, subjectThatMayWorkAgain, type Troubles } from "./troubles.ts";

/**
 * The log of one stream, read so that a row that is no event of this program stops that stream and
 * no other. A store parses whatever it reads. A row that its schema refuses, as one written by a
 * program with other limits, would otherwise fail every reading that comes across it: a pass of
 * the work, a listing, the start of boros.
 */

/** What a schema refuses in a value, each with the field it is in when it is in one. None for a value that it takes. */
export function refusedIn(schema: z.ZodType, value: unknown): string[] {
  const read = schema.safeParse(value);
  if (read.success) return [];
  return read.error.issues.map((issue) => {
    const field = issue.path.join(".");
    return field === "" ? issue.message : `${field}: ${issue.message}`;
  });
}

/** Why a part of a row of the log is not what its schema reads, or nothing when it is. */
export function refusalOf(part: string, schema: z.ZodType, value: unknown): string | undefined {
  const refused = refusedIn(schema, value);
  return refused.length === 0 ? undefined : `Its ${part} is refused: ${refused.join("; ")}`;
}

/** What tells the kind of an event, whatever else the event holds. */
const KindSchema = z.object({ type: z.string() });

/**
 * Why a value is no event that this program reads, or nothing when it is one. The kind that the
 * value says it is of is named, when it says one: it is the first thing that whoever mends the
 * log asks.
 */
export function whyNoEvent(body: unknown): string | undefined {
  const said = KindSchema.safeParse(body);
  const part = said.success ? `body, which says it is a ${said.data.type},` : "body";
  return refusalOf(part, StreamEventSchema, body);
}

/**
 * What a store answers, by throwing it, when it is asked for the events of a stream and one of
 * them cannot be read. It says which event and why, and carries the events before that one, which
 * were read. Nothing in the log is changed by it: the row stays as it is, for a person to look at.
 */
export class UnreadableLog extends Error {
  /** The events before the one that could not be read, in order. */
  readonly before: readonly StoredEvent[];

  constructor(stream: StreamId, before: readonly StoredEvent[], why: string) {
    super(`The event ${before.length + 1} of the stream ${stream} cannot be read. ${why}`);
    this.before = before;
  }
}

export function freezeWithAllItHolds<Value>(value: Value): Value {
  if (typeof value !== "object" || value === null) return value;
  for (const held of Object.values(value)) freezeWithAllItHolds(held);
  Object.freeze(value);
  return value;
}

/** A stream as its log gives it: the events that were read, and the state of the stream. */
export type Log = {
  readonly history: readonly StoredEvent[];
  readonly state: StreamState;
};

/** What the trouble of a log that cannot be read is about: that one stream, the same way wherever it is read. */
function subjectOfLogOfStream(stream: StreamId): SubjectOfTrouble {
  return subjectThatMayWorkAgain(`the log of the stream ${stream}`);
}

/**
 * Reads the log of a stream. One that holds an event that cannot be read gives the events before
 * it and the state the kernel has for a log that makes no sense, in which a stream takes no command
 * and waits for nothing. It is told as a trouble where there is someone to tell, which and why:
 * said once for as long as it lasts, and it lasts until a person mends the log. Any other failure
 * of the store is thrown.
 */
export async function logOf(
  tx: Pick<WorkTransaction, "eventsOf">,
  stream: StreamId,
  troubles?: Troubles,
): Promise<Log> {
  try {
    const history = await tx.eventsOf(stream);
    troubles?.tell(subjectOfLogOfStream(stream), []);
    return { history, state: stateOf(history) };
  } catch (failure) {
    if (!(failure instanceof UnreadableLog)) throw failure;
    troubles?.tell(subjectOfLogOfStream(stream), [failure.message]);
    return { history: failure.before, state: unreadable(stateOf(failure.before)) };
  }
}
