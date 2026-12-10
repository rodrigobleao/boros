import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";

// Only node built-ins: the deploy guard uses this module before anything else of the heart loads.

/** The log of the move to the release checkout, one timed line per step: it says where a slow move spent its time. */
export function moveLogPath(home: string): string {
  return join(home, "logs", "release-move.log");
}

/** Appends one timed line to the move log. A log that cannot be written is reported, never fails the move. */
export function logMove(home: string, message: string, now: Date = new Date()): void {
  const file = moveLogPath(home);
  try {
    mkdirSync(dirname(file), { recursive: true });
    appendFileSync(file, `${now.toISOString()} ${message}\n`);
  } catch (e) {
    console.error(`could not write ${file}: ${e instanceof Error ? e.message : String(e)}`);
  }
}
