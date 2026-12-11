import type { LoggedEvent } from "@boros/shared";
import type { EventLog } from "./log";

const BATCH = 100;

export interface FollowOptions {
  log: EventLog;
  project: string;
  /** The last `seq` the reader already has. */
  after: number;
  send: (events: LoggedEvent[], next: number) => void;
  /** Reading or sending failed: the stream has ended. */
  failed: (error: unknown) => void;
}

/**
 * Sends a project's events after `after`, then each new one, until the returned function is called. The first send
 * comes even when there is nothing to catch up on. It reads the database outside the writer's call, so an event of a
 * transaction that rolled back is never sent.
 */
export function followEvents({ log, project, after, send, failed }: FollowOptions): () => void {
  let cursor = after;
  let first = true;
  let scheduled = false;
  let stopped = false;

  const stop = () => {
    stopped = true;
    remove();
  };
  const drain = () => {
    scheduled = false;
    if (stopped) return;
    try {
      const page = log.ofProject(project, cursor, BATCH);
      cursor = page.next;
      if (first || page.events.length > 0) send(page.events, page.next);
      first = false;
      if (page.more) schedule();
    } catch (e) {
      stop();
      failed(e);
    }
  };
  const schedule = () => {
    if (scheduled || stopped) return;
    scheduled = true;
    setImmediate(drain);
  };

  const remove = log.onAppend(schedule);
  schedule();
  return stop;
}
