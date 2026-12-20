import { execFileSync } from "node:child_process";
import { platform } from "node:os";

/**
 * What powers the machine now (boros#1555): AC, the battery (with its charge when known), or unknown when it cannot
 * be read (another platform, `pmset` missing or answering something else).
 */
export type PowerReading =
  | { source: "ac" }
  | { source: "battery"; percent: number | null }
  | { source: "unknown"; why: string };

/** macOS: reads `pmset -g batt` (`Now drawing from 'Battery Power'` then ` -InternalBattery-0 … 85%; discharging`). */
export function fromPmset(output: string): PowerReading {
  const from = /Now drawing from '([^']+)'/.exec(output)?.[1];
  if (!from) return { source: "unknown", why: "pmset did not say what the machine draws from" };
  if (/^AC Power$/i.test(from)) return { source: "ac" };
  if (/^Battery Power$/i.test(from)) {
    const pct = Number(/(\d{1,3})%/.exec(output)?.[1]);
    return { source: "battery", percent: Number.isInteger(pct) && pct >= 0 && pct <= 100 ? pct : null };
  }
  return { source: "unknown", why: `pmset says it draws from '${from}'` };
}

/** Runs a command and returns its standard output (throws when it fails). */
export type RunCommand = (cmd: string, args: string[]) => string;

const runCommand: RunCommand = (cmd, args) =>
  execFileSync(cmd, args, { encoding: "utf8", timeout: 5_000, stdio: ["ignore", "pipe", "ignore"] });

/** The machine's power source now. Never throws: a failure is an unknown reading that says why. */
export function readPower(run: RunCommand = runCommand, os: string = platform()): PowerReading {
  if (os !== "darwin")
    return { source: "unknown", why: `reading the power source is not supported on ${os}` };
  try {
    return fromPmset(run("pmset", ["-g", "batt"]));
  } catch (e) {
    return { source: "unknown", why: `pmset failed: ${e instanceof Error ? e.message : String(e)}` };
  }
}

/** The real power source is read at most this often: `pmset` costs a process per read. */
export const READ_EVERY_MS = 30_000;

/** The machine's power source for the daemon, read at most every READ_EVERY_MS (`now` and `read` for tests). */
export function systemPower(
  read: () => PowerReading = () => readPower(),
  now: () => number = Date.now,
): () => PowerReading {
  let last: { at: number; reading: PowerReading } | null = null;
  return () => {
    const at = now();
    if (last && at - last.at < READ_EVERY_MS) return last.reading;
    last = { at, reading: read() };
    return last.reading;
  };
}

export interface PowerWatchDeps {
  /** The power port: the machine's power source now (tests use a fake). */
  read: () => PowerReading;
  /** scheduler.batteryMinPercent. */
  minPercent: () => number;
  /** How many cards run now. */
  running: () => number;
  notify: (title: string, body: string) => void;
  warn: (line: string) => void;
  /** Keep running cards paused between turns; called on every check while the hold lasts (idempotent). */
  park: () => void;
  /** The hold began: commit every running card's work on its branch. */
  checkpoint: () => void;
  /** The hold ended: running cards take turns again and new cards may start. */
  release: () => void;
}

/** The notification titles of the battery watch. */
export const ON_BATTERY_TITLE = "boros is running on battery";
export const BATTERY_LOW_TITLE = "Battery low: boros paused its cards";

/**
 * The battery watch (boros#1555), checked once per tick. On battery with cards running it warns once per battery
 * period (the period ends when AC power returns). Under scheduler.batteryMinPercent it holds: no new card starts and
 * running cards are checkpointed and paused between turns, until AC power returns or the charge rises above the
 * threshold. It never changes an eat state: the scheduler reads the hold, the economy never hears of it. A power
 * source it cannot read holds nothing, and is logged once until it can be read again.
 */
export class PowerWatch {
  private warned = false;
  private unreadable = false;
  private held: string | null = null;

  constructor(private readonly d: PowerWatchDeps) {}

  /** Why no new card starts and running cards are paused for the battery, or null. */
  hold(): string | null {
    return this.held;
  }

  check(): void {
    let reading: PowerReading;
    try {
      reading = this.d.read();
    } catch (e) {
      reading = { source: "unknown", why: e instanceof Error ? e.message : String(e) };
    }
    if (reading.source === "unknown") {
      if (!this.unreadable)
        this.d.warn(`power: cannot read the power source (${reading.why}); nothing is held for the battery`);
      this.unreadable = true;
      this.end();
      return;
    }
    this.unreadable = false;
    if (reading.source === "ac") {
      this.warned = false;
      this.end();
      return;
    }
    const running = this.d.running();
    const min = this.d.minPercent();
    const pct = reading.percent;
    if (!this.warned && running > 0) {
      this.warned = true;
      this.d.notify(
        ON_BATTERY_TITLE,
        `${running} card${running === 1 ? "" : "s"} running${pct === null ? "" : ` at ${pct}%`}. Under ${min}% (scheduler.batteryMinPercent) boros pauses them and starts no new card until AC power returns.`,
      );
    }
    // Held, it stays held at the threshold itself: it ends once the charge rises above it.
    const low = pct !== null && (pct < min || (this.held !== null && pct <= min));
    if (!low || pct === null) {
      this.end();
      return;
    }
    const reason = `battery at ${pct}%, under scheduler.batteryMinPercent ${min}%: no new card starts and running cards are paused until AC power returns or the charge rises above ${min}%`;
    const starting = this.held === null;
    this.held = reason;
    this.d.park();
    if (!starting) return;
    this.d.checkpoint();
    // With no card running there is nothing to checkpoint: the notice says only that no card starts.
    const paused =
      running === 0
        ? "no card is running and no new card starts"
        : `${running} running card${running === 1 ? "" : "s"} checkpointed and paused, no new card starts`;
    this.d.notify(
      BATTERY_LOW_TITLE,
      `Battery at ${pct}% (under ${min}%): ${paused}. Everything continues by itself when AC power returns or the charge rises above ${min}%.`,
    );
  }

  private end(): void {
    if (this.held === null) return;
    this.held = null;
    this.d.release();
  }
}
