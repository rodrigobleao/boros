import type { Cursor, PlacedEvent } from "../log/cursor.ts";
import type { Application } from "../ports.ts";
import type { ProjectConfig } from "../project/project.ts";
import { streamsOf } from "./front.ts";
import type { StreamReading } from "./streams-read.ts";

/**
 * What an entry point reads to show the work of a project as it goes: the streams as they are, and
 * then every event as it is recorded. It is part of the front of the application, beside `front.ts`.
 */

type Reader = Pick<Application, "store">;

/** The streams of a project, and the place of the log to follow them from. */
export type Board = {
  readonly cursor: Cursor;
  readonly streams: readonly StreamReading[];
};

/** Where the log ends now. Whoever follows from here gets only what happens from now on. */
export function endOfLog(app: Reader): Promise<Cursor> {
  return app.store.transaction((tx) => tx.lastCursor());
}

/**
 * The streams of a project, with the cursor to follow them from. The cursor is read before the
 * streams: what is recorded between the two readings is then in the streams already and comes once
 * more to whoever follows, which changes nothing, and nothing that happens is ever missed.
 */
export async function boardOf(app: Reader, project: ProjectConfig): Promise<Board> {
  const cursor = await endOfLog(app);
  return { cursor, streams: await streamsOf(app, project) };
}

/** The events of a project after a cursor, in the order they were recorded across its streams, at most `limit`. */
export function eventsAfter(
  app: Reader,
  project: ProjectConfig,
  after: Cursor,
  limit: number,
): Promise<PlacedEvent[]> {
  const origin = { organization: project.organization, project: project.id };
  return app.store.transaction((tx) => tx.eventsAfter(origin, after, limit));
}
