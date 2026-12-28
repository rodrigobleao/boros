import { type Application, type Cursor, endOfLog } from "@boros/application";
import { MS_PER_SECOND } from "@boros/kernel";
import { atAPace, type Paced } from "../shared/readings.ts";

/**
 * How often a boros that serves reads where its log ends. Reading one cursor costs the store almost
 * nothing, and an order given on the command line should feel carried out at once.
 */
export const WATCHING_EVERY_MS = MS_PER_SECOND;

/** What the trouble of a reading of the end of the log that failed is about. */
const TROUBLE_SUBJECT_OF_LOG_WATCH = "the watch of the end of the log";

/**
 * Reads where the log ends now, and again each time so long has passed, until it is stopped.
 * `onMoved` is told each time the log has grown since the last reading: another process, such as a
 * command of the command line, wrote to the store, and nothing else tells the boros that serves. The
 * first reading is where it starts from, and is no news. What boros writes itself moves the log too,
 * and costs one more look at most.
 */
export function watchTheLog(
  app: Pick<Application, "store" | "troubles">,
  everyMs: number,
  onMoved: () => void,
): Paced {
  let seen: Cursor | undefined;
  const readWhetherLogMoved = async (): Promise<number> => {
    const end = await endOfLog(app);
    const moved = seen !== undefined && end > seen;
    seen = end;
    return moved ? 1 : 0;
  };
  return atAPace(app.troubles, TROUBLE_SUBJECT_OF_LOG_WATCH, readWhetherLogMoved, {
    everyMs,
    onOpened: onMoved,
  });
}
