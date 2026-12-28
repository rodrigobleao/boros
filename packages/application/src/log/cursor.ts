import { z } from "zod";
import type { StoredEvent } from "../ports.ts";

/**
 * A place in the log of events: after which event a reading goes on. It grows with every event that
 * is recorded, whatever its stream and its project, and the store keeps it with the event, so it
 * names the same place after boros starts again. Whoever follows the work keeps the cursor of the
 * last event it saw, and asks for what came after it.
 */
// unobservable: types: only the types read the name of a brand, which keeps a cursor apart from any other number
export const CursorSchema = z.number().int().nonnegative().brand("Cursor");
export type Cursor = z.infer<typeof CursorSchema>;

/** The place before the first event. Whoever reads from it reads everything. */
export const START_OF_LOG: Cursor = CursorSchema.parse(0);

/** An event with its place in the log: the cursor to go on from once it was read. */
export type PlacedEvent = {
  readonly cursor: Cursor;
  readonly event: StoredEvent;
};
