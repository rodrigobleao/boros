import { type Application, type LogAndOrdersSeen, lookAtLogAndOrders } from "@boros/application";
import { MS_PER_SECOND } from "@boros/kernel";
import { atAPace, type Paced } from "../shared/readings.ts";

/**
 * How often a boros that serves reads where its log ends. Reading one cursor costs the store almost
 * nothing, and an order given on the command line should feel carried out at once.
 */
export const WATCHING_EVERY_MS = MS_PER_SECOND;

/** What the trouble of a reading of the end of the log that failed is about. */
const TROUBLE_SUBJECT_OF_LOG_WATCH = "the watch of the end of the log";

export function watchTheLog(
  app: Pick<Application, "store" | "projects" | "troubles">,
  everyMs: number,
  onMoved: () => void,
): Paced {
  let seen: LogAndOrdersSeen | undefined;
  const readWhetherLogMoved = async (): Promise<number> => {
    const before = seen;
    seen = await lookAtLogAndOrders(app);
    if (before === undefined) return 0;
    return seen.endOfLog > before.endOfLog || seen.markOfOrders !== before.markOfOrders ? 1 : 0;
  };
  return atAPace(app.troubles, TROUBLE_SUBJECT_OF_LOG_WATCH, readWhetherLogMoved, {
    everyMs,
    onOpened: onMoved,
  });
}
