import type { ServerResponse } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import { type Application, CursorSchema, endOfLog, eventsAfter, type PlacedEvent } from "@boros/application";
import { z } from "zod";
import {
  EVENT_STREAM_TYPE,
  FEED_HEARTBEAT_MS,
  FEED_POLL_MS,
  MAX_FEED_BATCH_EVENTS,
  MAX_FEED_CLIENTS,
  OK,
} from "./constants.ts";
import { projectOf } from "./handlers.ts";
import { conflict, tooManyFollowers } from "./problem.ts";
import type { Call, Following, Reply } from "./route.ts";

/**
 * A cursor as a client writes it, in the address or in a header: digits alone, and no more of
 * them than a number holds exactly.
 */
const CursorTextSchema = z
  .string()
  .regex(/^[0-9]{1,15}$/)
  .transform(Number)
  .pipe(CursorSchema);

export const FeedQuerySchema = z.strictObject({
  /**
   * The cursor to go on from: the `cursor` that the list of streams answered, or the `id` of the
   * last message that was read. Left out, the feed carries only what happens from now on. A
   * `Last-Event-ID` header, which a client sends when it comes back, counts instead of it.
   */
  after: CursorTextSchema.optional(),
});

/**
 * Follows the work of a project from where the client says it stopped reading: by the header that
 * a client sends when it comes back, or else by the address, or else from the end of the log. A
 * cursor after the end of the log is refused.
 */
export async function followProject(call: Call): Promise<Reply> {
  const project = projectOf(call);
  const { after } = FeedQuerySchema.parse(call.query);
  const named = call.lastEventId === undefined ? after : CursorTextSchema.parse(call.lastEventId);
  const end = await endOfLog(call.app);
  // A cursor that the log never reached is of a log that was put back as it was earlier: what the
  // client drew is no longer what happened, and following from there would show it nothing.
  if (named !== undefined && named > end) {
    throw conflict(
      "The cursor is after the end of the log. Read the streams again, and follow from their cursor.",
    );
  }
  return { follow: { project, after: named ?? end } };
}

/** A line that carries nothing, which is a comment to whoever reads the feed: it says the line is alive. */
const HEARTBEAT = ":\n\n";

/** One message of a feed: the cursor to come back with, and the event as the events of a stream give it. */
function messageOf({ cursor, event }: PlacedEvent): string {
  return `id: ${cursor}\ndata: ${JSON.stringify(event)}\n\n`;
}

/**
 * The wait of a feed between two readings of the store: so many milliseconds, and no longer than
 * the feed lasts. It may end by failing once the feed ended, which nobody is told.
 */
export type Pause = (ms: number, ended: AbortSignal) => Promise<unknown>;

/** A wait on the clock of the machine. It is over as soon as its feed ended, so a feed that ended holds no process back. */
export const timedPause: Pause = (ms, ended) => sleep(ms, undefined, { signal: ended });

export type FeedParts = {
  readonly app: Application;
  /** A test hands in its own wait, so that it does not wait. */
  readonly pause: Pause;
  /** Where a failure of a line that is already open is written: its client can be told nothing more. */
  readonly onFailure: (error: unknown) => void;
};

/**
 * The feeds that are open. Each one is a client that follows the work of a project on a line that
 * stays open: every event of the project, in the order it was recorded, as one message whose id is
 * the cursor to come back with. The store is asked again and again, since another process may
 * write to it, and a comment is sent when nothing was for a while.
 */
export class Feeds {
  private readonly parts: FeedParts;
  /** What ends each line that is open. As many as there are clients. */
  private readonly lines = new Set<() => void>();

  constructor(parts: FeedParts) {
    this.parts = parts;
  }

  /**
   * Opens a line to a client, and refuses when as many as boros serves are open already. The
   * line ends when the client goes away, which frees its place at once, when `allowed` no longer
   * holds, when reading the store fails, or when every line is ended.
   */
  open(response: ServerResponse, following: Following, allowed: () => boolean): void {
    // A client that went away while its request was read is told nothing, and would never free a place.
    if (response.destroyed) return;
    if (this.lines.size >= MAX_FEED_CLIENTS) throw tooManyFollowers();
    const ending = new AbortController();
    const end = () => {
      ending.abort();
      this.lines.delete(end);
      response.end();
    };
    this.lines.add(end);
    response.once("close", end);
    // The line serves one client for as long as it lasts, so its connection is not kept for another request.
    response.writeHead(OK, {
      "content-type": `${EVENT_STREAM_TYPE}; charset=utf-8`,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      connection: "close",
    });
    // Said at once, so that the client and whatever stands between know that the line is open.
    response.write(HEARTBEAT);
    const { signal } = ending;
    const carried = this.carry(response, following, signal, () => !signal.aborted && allowed());
    // A failure after the line ended is of a wait or of a reading that nobody waits for any more.
    carried.catch((error) => signal.aborted || this.parts.onFailure(error)).finally(end);
  }

  /** Ends every line, as when the server closes: a line that stayed open would keep it from closing. */
  end(): void {
    for (const end of [...this.lines]) end();
  }

  /** Sends what is recorded for as long as the line is open, a turn at a time. */
  private async carry(
    response: ServerResponse,
    following: Following,
    ended: AbortSignal,
    open: () => boolean,
  ): Promise<void> {
    const { app, pause } = this.parts;
    let cursor = following.after;
    let quietMs = 0;
    while (open()) {
      // A client that reads slower than boros writes is waited for: nothing more is read for it meanwhile.
      const batch = response.writableNeedDrain
        ? []
        : await eventsAfter(app, following.project, cursor, MAX_FEED_BATCH_EVENTS);
      if (!open()) return;
      for (const placed of batch) response.write(messageOf(placed));
      cursor = batch.at(-1)?.cursor ?? cursor;
      quietMs = batch.length > 0 ? 0 : quietMs + FEED_POLL_MS;
      if (quietMs >= FEED_HEARTBEAT_MS) {
        response.write(HEARTBEAT);
        quietMs = 0;
      }
      // A reading that came back full has more behind it, which is read at once.
      await pause(batch.length === MAX_FEED_BATCH_EVENTS ? 0 : FEED_POLL_MS, ended);
    }
  }
}
