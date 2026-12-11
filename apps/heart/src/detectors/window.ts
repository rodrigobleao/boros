import type { LoggedEvent } from "@boros/shared";
import type { Db } from "../db/database";
import type { EventLog } from "../events/log";

const PAGE = 500;

/**
 * The recent window of the event log the detectors read (HEART-129). The first read seeks the window's start once
 * (walking `seq` back from the newest event); later reads only take the events appended since, and drop those older
 * than the window, so a tick costs what was appended since the last one.
 */
export class EventWindow {
  private events: LoggedEvent[] = [];
  private cursor: number | null = null;

  constructor(
    private readonly db: Db,
    private readonly log: EventLog,
  ) {}

  /** The readable events of the last `minutes` before `now`, oldest first. */
  read(now: Date, minutes: number): readonly LoggedEvent[] {
    const since = new Date(now.getTime() - minutes * 60_000).toISOString();
    if (this.cursor === null)
      this.cursor =
        this.db.get<{ seq: number }>("SELECT seq FROM events WHERE at < ? ORDER BY seq DESC LIMIT 1", since)
          ?.seq ?? 0;
    for (;;) {
      const page = this.log.after(this.cursor, PAGE);
      for (const stored of page) {
        this.cursor = stored.seq;
        if (stored.event) this.events.push(stored.event);
      }
      if (page.length < PAGE) break;
    }
    const first = this.events.findIndex((e) => e.at >= since);
    this.events = first === -1 ? [] : this.events.slice(first);
    return this.events;
  }
}
