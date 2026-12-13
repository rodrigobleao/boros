import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/**
 * The watchdog's status file (`status.json` in its folder), read by `boros watchdog status` without the heart. The
 * CLI reads it with its own copy of this shape (apps/heart/src/cli/watchdog.ts): only add fields.
 */
export const STATUS_FILE = "status.json";

/** `boros watchdog restart` creates this file in the watchdog's folder; the watchdog takes it on its next poll. */
export const RESTART_REQUEST_FILE = "restart-request";

/**
 * `boros watchdog restore <name>` writes the backup's file name into this file in the watchdog's folder; the watchdog
 * takes it on its next poll.
 */
export const RESTORE_REQUEST_FILE = "restore-request";

/** How many ladder steps the status keeps. */
export const STEPS_KEPT = 20;

export type StepKind =
  | "graceful-restart"
  | "forced-restart"
  | "gave-up"
  | "healthy-again"
  | "restart-requested"
  | "crash"
  | "rollback"
  | "rollback-refused"
  | "database-restored"
  | "database-restore-failed"
  | "database-intact"
  | "restore-refused"
  | "repair-started"
  | "repair-refused";

export interface Step {
  at: string;
  kind: StepKind;
  detail: string;
}

export interface Reading {
  at: string;
  /** healthy, unhealthy, or waiting for its volume (not broken). */
  state: "healthy" | "unhealthy" | "waiting";
  detail: string;
  version: string | null;
  uptimeSeconds: number | null;
  lastTickAt: string | null;
}

export type Rung = "idle" | "graceful" | "forced" | "gave-up";

export interface WatchdogStatus {
  version: 1;
  /** When the watchdog's process started. */
  startedAt: string;
  lastReading: Reading | null;
  steps: Step[];
  /** Restarts of the heart the watchdog did not order and that ended with an error (launchd's last exit). */
  crashes: number;
  ladder: { rung: Rung; since: string; reason: "unhealthy" | "requested" };
  /** When the heart's current process started (now minus its uptime), to notice restarts. */
  heartStartedAt: string | null;
  /**
   * The heart version the watchdog sees, since when (null when it was already running before the watchdog knew it,
   * so its deploy time is unknown) and the version it saw before (rollback.ts).
   */
  release: ReleaseSeen | null;
  /** The unhealthy stretch the ladder is climbing for, from its first restart until the heart is healthy again. */
  incident: IncidentSeen | null;
  /** The repair agent running now (repair.ts), so a restarted watchdog can stop and finish it. */
  repair: RepairSeen | null;
}

export interface IncidentSeen {
  /** When the ladder left idle for it. */
  since: string;
  /** When a repair agent was started for it: never a second one for the same incident. */
  repairedAt: string | null;
}

export interface RepairSeen {
  /** The incident file the agent's report is appended to. */
  incidentFile: string;
  /** The boros checkout's origin, read before the agent ran: the only URL its branch is pushed to. */
  origin: string;
  startedAt: string;
  /** The folder holding its working copy (`worktree`) and its temporary folder (`tmp`). */
  dir: string;
  branch: string;
  /** The commit of main the branch starts from. */
  base: string;
  /** The agent's process (group) id, once started. */
  pid: number | null;
}

export interface ReleaseSeen {
  version: string;
  since: string | null;
  previous: string | null;
}

export function emptyStatus(now: Date): WatchdogStatus {
  return {
    version: 1,
    startedAt: now.toISOString(),
    lastReading: null,
    steps: [],
    crashes: 0,
    ladder: { rung: "idle", since: now.toISOString(), reason: "unhealthy" },
    heartStartedAt: null,
    release: null,
    incident: null,
    repair: null,
  };
}

/** The status persisted in `dir`, so a restarted watchdog keeps its crash count and steps. */
export function loadStatus(dir: string, now: Date): WatchdogStatus {
  const fresh = emptyStatus(now);
  try {
    const raw: unknown = JSON.parse(readFileSync(join(dir, STATUS_FILE), "utf8"));
    if (typeof raw !== "object" || raw === null || (raw as { version?: unknown }).version !== 1) return fresh;
    const r = raw as Partial<WatchdogStatus>;
    return {
      ...fresh,
      steps: Array.isArray(r.steps) ? r.steps.slice(-STEPS_KEPT) : [],
      crashes: typeof r.crashes === "number" ? r.crashes : 0,
      lastReading: r.lastReading ?? null,
      heartStartedAt: typeof r.heartStartedAt === "string" ? r.heartStartedAt : null,
      release: releaseSeen(r.release),
      incident: incidentSeen(r.incident),
      repair: repairSeen(r.repair),
    };
  } catch {
    // No status yet, or a damaged one: start a fresh count.
    return fresh;
  }
}

function releaseSeen(raw: unknown): ReleaseSeen | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.version !== "string") return null;
  return {
    version: r.version,
    since: typeof r.since === "string" ? r.since : null,
    previous: typeof r.previous === "string" ? r.previous : null,
  };
}

function incidentSeen(raw: unknown): IncidentSeen | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.since !== "string") return null;
  return { since: r.since, repairedAt: typeof r.repairedAt === "string" ? r.repairedAt : null };
}

function repairSeen(raw: unknown): RepairSeen | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  const { incidentFile, origin, startedAt, dir, branch, base, pid } = r;
  if (
    typeof incidentFile !== "string" ||
    typeof origin !== "string" ||
    typeof startedAt !== "string" ||
    typeof dir !== "string" ||
    typeof branch !== "string" ||
    typeof base !== "string"
  )
    return null;
  return { incidentFile, origin, startedAt, dir, branch, base, pid: typeof pid === "number" ? pid : null };
}

/** Written atomically: the CLI may read it at any time. */
export function saveStatus(dir: string, status: WatchdogStatus): void {
  const file = join(dir, STATUS_FILE);
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(status, null, 2)}\n`);
  renameSync(tmp, file);
}

/** True, and the request removed, when `boros watchdog restart` asked for a restart. */
export function takeRestartRequest(dir: string): boolean {
  const file = join(dir, RESTART_REQUEST_FILE);
  if (!existsSync(file)) return false;
  rmSync(file, { force: true });
  return true;
}

/** The backup name `boros watchdog restore` asked for, and the request removed; null when there is none. */
export function takeRestoreRequest(dir: string): string | null {
  const file = join(dir, RESTORE_REQUEST_FILE);
  if (!existsSync(file)) return null;
  let name: string;
  try {
    name = readFileSync(file, "utf8").trim();
  } finally {
    rmSync(file, { force: true });
  }
  return name;
}
