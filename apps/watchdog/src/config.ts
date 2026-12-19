import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  symlinkSync,
  unlinkSync,
} from "node:fs";
import { isAbsolute, join, resolve } from "node:path";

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
  /**
   * Where the watchdog writes its incident files (the ladder's episodes, the database repair's and the repair
   * agent's incidents); `<stateDir>/incidents` when absent. An absolute path.
   */
  incidentsDir?: string;
}

/** The incidents folder's name inside the watchdog's folder (restore.ts INCIDENTS_DIR), where every writer goes. */
const DEFAULT_INCIDENTS = "incidents";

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
  const incidents = record.incidentsDir;
  if (incidents !== undefined) {
    if (typeof incidents !== "string" || !isAbsolute(incidents))
      throw new Error('the watchdog config has an invalid "incidentsDir" (an absolute path)');
    out.incidentsDir = incidents;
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

/** The folder the watchdog's incident files go to: the configured one, or `<stateDir>/incidents`. */
export function incidentsFolder(config: WatchdogConfig): string {
  return config.incidentsDir ?? join(config.stateDir, DEFAULT_INCIDENTS);
}

/**
 * Points `<stateDir>/incidents`, where every incident writer and the heart's reader look, at the configured
 * incidents folder: creates the folder, moves into it the files a previous run left in a real `<stateDir>/incidents`,
 * and replaces that one with a link. Returns the configured folder's real path (the sandbox matches real paths), for
 * the repair sandbox to write to; null when none is configured (or it is the default), where it only creates the
 * default folder and the sandbox gains nothing. Throws with the path that failed.
 */
export function linkIncidentsFolder(config: WatchdogConfig): string | null {
  const target = incidentsFolder(config);
  const link = join(config.stateDir, DEFAULT_INCIDENTS);
  try {
    mkdirSync(target, { recursive: true });
    const real = realpathSync(target);
    mkdirSync(config.stateDir, { recursive: true });
    if (resolve(target) === resolve(link)) return null;
    if (existsSync(link) || isLink(link)) {
      if (isLink(link)) {
        if (resolve(config.stateDir, readlinkSync(link)) === resolve(target)) return real;
        unlinkSync(link);
      } else if (realpathSync(link) === real) {
        // The configured path is the default folder under another name: nothing new for the sandbox.
        return null;
      } else {
        for (const name of readdirSync(link)) moveInto(join(link, name), join(real, name));
        rmdirSync(link);
      }
    }
    symlinkSync(target, link, "dir");
    return real;
  } catch (e) {
    throw new Error(
      `cannot point ${link} at the incidents folder ${target}: ${e instanceof Error ? e.message : String(e)}`,
    );
  }
}

function isLink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    // Nothing there: no link.
    return false;
  }
}

/** Moves a left-over incident (or the episodes folder) into the configured folder, merging folders. */
function moveInto(from: string, to: string): void {
  if (existsSync(to) && lstatSync(from).isDirectory() && lstatSync(to).isDirectory()) {
    for (const name of readdirSync(from)) moveInto(join(from, name), join(to, name));
    rmdirSync(from);
    return;
  }
  try {
    renameSync(from, to);
  } catch (e) {
    // The configured folder may be on another volume, where a rename cannot go.
    if ((e as NodeJS.ErrnoException).code !== "EXDEV") throw e;
    cpSync(from, to, { recursive: true });
    rmSync(from, { recursive: true, force: true });
  }
}
