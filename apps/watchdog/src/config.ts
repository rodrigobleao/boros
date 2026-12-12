import { readFileSync } from "node:fs";

/**
 * What `boros install` writes next to the watchdog's copy (config.json). The watchdog reads nothing else from boros:
 * it must keep running when the boros checkout is broken or missing.
 */
export interface WatchdogConfig {
  /** The heart's health endpoint (`http://127.0.0.1:<port>/api/health`). */
  healthUrl: string;
  /** The CLI bearer token file (ADR 0022). */
  tokenFile: string;
  /** The heart's launchd service target (`gui/<uid>/dev.boros.heart`). */
  heartService: string;
  /** The heart's VAPID keys. */
  vapidFile: string;
  /** The heart's snapshot of its Web Push subscriptions, next to vapid.json. */
  subscriptionsFile: string;
  /** The boot step's volume wait-status file (HEART-73): a heart waiting for its volume is not broken. */
  waitStatusFile: string;
  /** The watchdog's own folder: status.json and restart requests. */
  stateDir: string;
  /** The watchdog's log. */
  logFile: string;
  /**
   * The repair agent's command (repair.ts), run in its sandbox with its brief on standard input; Claude Code headless
   * when absent.
   */
  repairCommand?: string[];
}

const KEYS = [
  "healthUrl",
  "tokenFile",
  "heartService",
  "vapidFile",
  "subscriptionsFile",
  "waitStatusFile",
  "stateDir",
  "logFile",
] as const satisfies ReadonlyArray<keyof WatchdogConfig>;

/** The config in `raw`; throws naming the first missing or invalid field. */
export function parseConfig(raw: unknown): WatchdogConfig {
  if (typeof raw !== "object" || raw === null) throw new Error("the watchdog config is not a JSON object");
  const record = raw as Record<string, unknown>;
  const out: Partial<WatchdogConfig> = {};
  for (const key of KEYS) {
    const value = record[key];
    if (typeof value !== "string" || value.length === 0)
      throw new Error(`the watchdog config has no valid "${key}" (a non-empty string)`);
    out[key] = value;
  }
  const command = record.repairCommand;
  if (command !== undefined) {
    if (
      !Array.isArray(command) ||
      command.length === 0 ||
      !command.every((part) => typeof part === "string" && part.length > 0)
    )
      throw new Error(
        'the watchdog config has an invalid "repairCommand" (a non-empty list of non-empty strings)',
      );
    out.repairCommand = command;
  }
  return out as WatchdogConfig;
}

export function readConfig(file: string): WatchdogConfig {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    throw new Error(`cannot read the watchdog config ${file}: ${e instanceof Error ? e.message : String(e)}`);
  }
  return parseConfig(raw);
}
