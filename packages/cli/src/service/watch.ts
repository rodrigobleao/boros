import { writeSync } from "node:fs";
import type { Application, Passes } from "@boros/application";
import { type Instant, MS_PER_MINUTE, MS_PER_SECOND } from "@boros/kernel";
import { EXIT_FAILED } from "../constants.ts";

/**
 * How often the watch compares the clock with the start of the pass under way. A few seconds late
 * on a limit of one minute, the shortest there is, and a comparison costs nothing.
 */
export const WATCH_EVERY_MS = 5 * MS_PER_SECOND;

/** The file descriptor of the error output, which the line is written to at once, before the process ends. */
const ERROR_OUTPUT = 2;

/** What the watch knows of the passes of the work since this boros started. */
export type PassRecord = {
  /** The pass under way, counted from 1, and since when. Nothing while the work waits. */
  readonly underWay: { readonly pass: number; readonly since: Instant } | undefined;
  /** When the last pass ended. Nothing before the first one did. */
  readonly lastEndedAt: Instant | undefined;
  /** When the work last had nothing to do. Nothing before the first time it had nothing. */
  readonly lastIdleAt: Instant | undefined;
};

/** How a stuck boros ends: the line it says, and the end of the process. A test hands in its own. */
export type Ending = {
  readonly say: (line: string) => void;
  readonly end: (code: number) => void;
};

/** The ending of the process itself: the line goes out before the process ends, whatever the error output is. */
export const PROCESS_ENDING: Ending = {
  say: (line) => writeSync(ERROR_OUTPUT, `${line}\n`),
  end: (code) => process.exit(code),
};

/** How a boros that serves watches its work: how often it looks, and how it ends when the work is stuck. */
export type Watching = { readonly everyMs: number; readonly ending: Ending };

/** The watch of a boros that serves for real: every few seconds, and the end of its own process. */
export const SERVING_WATCH: Watching = { everyMs: WATCH_EVERY_MS, ending: PROCESS_ENDING };

const instantAsDateText = (instant: Instant) => new Date(instant).toISOString();

/**
 * The watch of the work of a boros that serves, which ends the process when a pass of the work has
 * been under way for longer than `longestPassMinutes` of the policy, so that the service starts boros
 * again. A pass never waits for runs or gates, which are jobs, so one that lasts that long is stuck:
 * a call that never returns, or a lock that is never given. The next boros finds what was under way
 * in the log, as after any restart. Its timer does not depend on the work, which may be the one stuck.
 */
export class Watch {
  private readonly app: Pick<Application, "clock" | "policy">;
  private readonly watching: Watching;
  private passes = 0;
  private record: PassRecord = { underWay: undefined, lastEndedAt: undefined, lastIdleAt: undefined };
  private timer: NodeJS.Timeout | undefined;

  constructor(app: Pick<Application, "clock" | "policy">, watching: Watching) {
    this.app = app;
    this.watching = watching;
  }

  /** The hooks that the work tells of its passes. */
  readonly hooks = {
    began: () => {
      this.passes += 1;
      this.record = { ...this.record, underWay: { pass: this.passes, since: this.app.clock.now() } };
    },
    ended: () => {
      this.record = { ...this.record, underWay: undefined, lastEndedAt: this.app.clock.now() };
    },
    idle: () => {
      this.record = { ...this.record, lastIdleAt: this.app.clock.now() };
    },
  } satisfies Passes;

  /** What is known of the passes now. */
  passesSoFar(): PassRecord {
    return this.record;
  }

  /** Compares the clock with the start of the pass under way, once, and ends the process when the pass is past the limit. */
  look(): void {
    const limit = this.app.policy.longestPassMinutes;
    const { underWay, lastIdleAt } = this.record;
    if (limit === 0 || underWay === undefined) return;
    const lasted = this.app.clock.now() - underWay.since;
    if (lasted <= limit * MS_PER_MINUTE) return;
    const idle =
      lastIdleAt === undefined ? "never since boros started" : `at ${instantAsDateText(lastIdleAt)}`;
    this.watching.ending.say(
      `boros: pass ${underWay.pass} has been under way since ${instantAsDateText(underWay.since)}, ` +
        `for ${Math.floor(lasted / MS_PER_MINUTE)} minutes, past longestPassMinutes of the policy (${limit}); ` +
        `the work last had nothing to do ${idle}; ending so that the service starts boros again`,
    );
    this.watching.ending.end(EXIT_FAILED);
  }

  /** Looks every so often, until it is stopped. */
  start(): void {
    this.timer = setInterval(() => this.look(), this.watching.everyMs);
  }

  stop(): void {
    clearInterval(this.timer);
  }
}
