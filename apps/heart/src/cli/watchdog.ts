import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { SUBSCRIPTIONS_FILE } from "../notifications/notifier";
import type { BorosPaths } from "../paths";
import { waitStatusFile } from "../volume/wait";
import { type CommandResult, HEART_LABEL, heartLogsIn, plistPath } from "./install";

/** The watchdog's launchd agent (ADR 0041). */
export const WATCHDOG_LABEL = "dev.boros.watchdog";

/** The script that bundles apps/watchdog into one self-contained file. */
export const WATCHDOG_BUNDLER = join(import.meta.dirname, "../../../watchdog/scripts/bundle.mjs");

/**
 * The watchdog's files, written by apps/watchdog (status.ts). The watchdog shares no code with the heart, so these
 * names and the status shape are repeated here: change both sides together, and only add fields.
 */
const STATUS_FILE = "status.json";
const RESTART_REQUEST_FILE = "restart-request";
/** apps/watchdog/src/rollback.ts. */
const ROLLBACK_REQUEST_FILE = "rollback-request";
/** apps/watchdog/src/status.ts: holds the name of the backup to restore. */
const RESTORE_REQUEST_FILE = "restore-request";
/** The state database's backups under the data folder (apps/watchdog/src/backup.ts). */
const BACKUPS_DIR = "backups";
/** apps/watchdog/src/backup.ts: `state.<kind>.<ISO time with - for : and .>.db`. */
const BACKUP_NAME = /^state\.(daily|pre-update)\.(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z\.db$/;

export const WATCHDOG_USAGE =
  "boros watchdog <status | restart | rollback | backups | restore <name> | install>";

/** The watchdog's folder under the boros data folder: its copy, config, status and restart requests. */
export function watchdogDir(home: string): string {
  return join(home, "watchdog");
}

/** What the watchdog reads at start (apps/watchdog/src/config.ts). */
export interface WatchdogConfig {
  healthUrl: string;
  tokenFile: string;
  heartService: string;
  vapidFile: string;
  subscriptionsFile: string;
  waitStatusFile: string;
  stateDir: string;
  logFile: string;
}

export function watchdogConfig(o: {
  paths: Pick<BorosPaths, "home" | "cliToken" | "vapid">;
  port: number;
  uid: number;
  userHome: string;
}): WatchdogConfig {
  return {
    healthUrl: `http://127.0.0.1:${o.port}/api/health`,
    tokenFile: o.paths.cliToken,
    heartService: `gui/${o.uid}/${HEART_LABEL}`,
    vapidFile: o.paths.vapid,
    subscriptionsFile: join(dirname(o.paths.vapid), SUBSCRIPTIONS_FILE),
    waitStatusFile: waitStatusFile(o.userHome),
    stateDir: watchdogDir(o.paths.home),
    logFile: join(heartLogsIn(o.userHome), "watchdog.log"),
  };
}

const xml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** The watchdog's agent: always running, from its own copy, with no dependency on the boros checkout. */
export function watchdogPlist(o: {
  node: string;
  script: string;
  config: string;
  dir: string;
  logs: string;
}): string {
  const args = [o.node, o.script, o.config].map((a) => `<string>${xml(a)}</string>`).join("");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${WATCHDOG_LABEL}</string>
  <key>ProgramArguments</key><array>${args}</array>
  <key>WorkingDirectory</key><string>${xml(o.dir)}</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>30</integer>
  <key>StandardOutPath</key><string>${xml(join(o.logs, "watchdog.out.log"))}</string>
  <key>StandardErrorPath</key><string>${xml(join(o.logs, "watchdog.err.log"))}</string>
</dict></plist>
`;
}

export interface InstallWatchdogDeps {
  paths: Pick<BorosPaths, "home" | "cliToken" | "vapid">;
  /** The heart's web port (settings `web.port`). */
  port: number;
  uid: number;
  userHome: string;
  /** The node binary the watchdog runs with. */
  nodePath: string;
  /** Bundles apps/watchdog into `out` (scripts/bundle.mjs). */
  bundle: (out: string) => Promise<void>;
  /** Runs node and launchctl; never throws for a non-zero exit. */
  run: (cmd: string, args: string[]) => Promise<CommandResult>;
  /** Waits between launchctl calls (tests). */
  sleep?: (ms: number) => Promise<void>;
}

export type InstallWatchdogResult = { ok: true; text: string } | { ok: false; text: string };

/** How often `bootstrap` is tried before the install reports a failure. */
const BOOTSTRAP_TRIES = 5;
/** How long, in polls of GONE_POLL_MS, a retry waits for the old job to be gone. */
const GONE_POLLS = 40;
const GONE_POLL_MS = 500;

/**
 * Loads the agent from its plist file (launchd caches the definition it loaded, so the old job is booted out first).
 * `bootout` returns before the job is gone, and a `bootstrap` meanwhile fails (error 5 or 37) and would leave the
 * watchdog unloaded: after a failure this waits for the job to go and tries again.
 */
async function reloadWatchdog(d: InstallWatchdogDeps, plistFile: string): Promise<CommandResult> {
  const sleep = d.sleep ?? ((ms: number) => delay(ms));
  const domain = `gui/${d.uid}`;
  const service = `${domain}/${WATCHDOG_LABEL}`;
  const bootstrap = () => d.run("launchctl", ["bootstrap", domain, plistFile]);
  // Not loaded yet is fine: bootout only makes launchd read the new plist.
  await d.run("launchctl", ["bootout", service]);
  let boot = await bootstrap();
  for (let tries = 1; boot.exitCode !== 0 && tries < BOOTSTRAP_TRIES; tries++) {
    for (let poll = 0; poll < GONE_POLLS; poll++) {
      // `print` fails once launchd no longer knows the job.
      if ((await d.run("launchctl", ["print", service])).exitCode !== 0) break;
      await sleep(GONE_POLL_MS);
    }
    await sleep(tries * 1000);
    boot = await bootstrap();
  }
  return boot;
}

/**
 * Installs a self-contained copy of the watchdog under the data folder and its launchd agent. The copy is proved to
 * load on its own before it replaces the previous one, so a broken bundle never stops a working watchdog.
 */
export async function installWatchdog(d: InstallWatchdogDeps): Promise<InstallWatchdogResult> {
  const dir = watchdogDir(d.paths.home);
  mkdirSync(dir, { recursive: true });
  const script = join(dir, "watchdog.cjs");
  const fresh = join(dir, "watchdog.cjs.new");
  try {
    await d.bundle(fresh);
  } catch (e) {
    rmSync(fresh, { force: true });
    return { ok: false, text: `cannot bundle the watchdog: ${e instanceof Error ? e.message : String(e)}` };
  }
  const check = await d.run(d.nodePath, [fresh, "--check"]);
  if (check.exitCode !== 0) {
    rmSync(fresh, { force: true });
    return {
      ok: false,
      text: `the bundled watchdog does not run on its own: ${(check.stderr || check.stdout).trim()}`,
    };
  }
  renameSync(fresh, script);
  const config = join(dir, "config.json");
  writeFileSync(
    config,
    `${JSON.stringify(watchdogConfig({ paths: d.paths, port: d.port, uid: d.uid, userHome: d.userHome }), null, 2)}\n`,
  );
  const logs = heartLogsIn(d.userHome);
  mkdirSync(logs, { recursive: true });
  const plistFile = plistPath(d.userHome, WATCHDOG_LABEL);
  mkdirSync(dirname(plistFile), { recursive: true });
  writeFileSync(plistFile, watchdogPlist({ node: d.nodePath, script, config, dir, logs }));
  const boot = await reloadWatchdog(d, plistFile);
  if (boot.exitCode !== 0)
    return { ok: false, text: `launchctl bootstrap of the watchdog failed: ${boot.stderr.trim()}` };
  return {
    ok: true,
    text: `watchdog installed as a launchd service from ${script} (log ${join(logs, "watchdog.log")})`,
  };
}

/** The part of the watchdog's status file the CLI shows. */
export interface WatchdogStatusView {
  startedAt: string;
  lastReading: { at: string; state: string; detail: string; version: string | null } | null;
  steps: Array<{ at: string; kind: string; detail: string }>;
  crashes: number;
  ladder: { rung: string; since: string };
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const str = (v: unknown): v is string => typeof v === "string";

/** Validates the status file written by another program; null when it is missing or unreadable. */
export function parseWatchdogStatus(raw: unknown): WatchdogStatusView | null {
  if (!isObject(raw) || raw.version !== 1 || !str(raw.startedAt) || typeof raw.crashes !== "number")
    return null;
  const r = raw.lastReading;
  const lastReading =
    isObject(r) && str(r.at) && str(r.state) && str(r.detail)
      ? { at: r.at, state: r.state, detail: r.detail, version: str(r.version) ? r.version : null }
      : null;
  const steps = (Array.isArray(raw.steps) ? raw.steps : []).flatMap((s: unknown) =>
    isObject(s) && str(s.at) && str(s.kind) && str(s.detail)
      ? [{ at: s.at, kind: s.kind, detail: s.detail }]
      : [],
  );
  const l = raw.ladder;
  const ladder = isObject(l) && str(l.rung) && str(l.since) ? { rung: l.rung, since: l.since } : null;
  if (!ladder) return null;
  return { startedAt: raw.startedAt, lastReading, steps, crashes: raw.crashes, ladder };
}

export function readWatchdogStatus(home: string): WatchdogStatusView | null {
  try {
    return parseWatchdogStatus(JSON.parse(readFileSync(join(watchdogDir(home), STATUS_FILE), "utf8")));
  } catch {
    // No status file yet: the watchdog has not run.
    return null;
  }
}

/** How many ladder steps `boros watchdog status` prints. */
const STEPS_SHOWN = 5;

/** A reading older than this means the watchdog is not running. */
const STALE_READING_MS = 3 * 60_000;

export function formatWatchdogStatus(s: WatchdogStatusView | null, now: Date): string {
  if (!s)
    return "Watchdog: no status yet. Is it installed? Run `boros watchdog install` (or `boros install`) on macOS.";
  const lines = [`Watchdog: running since ${s.startedAt}`];
  if (s.lastReading) {
    const age = now.getTime() - Date.parse(s.lastReading.at);
    const version = s.lastReading.version ? ` (heart ${s.lastReading.version})` : "";
    lines.push(
      `Last health reading ${s.lastReading.at}: ${s.lastReading.state}${version}, ${s.lastReading.detail}`,
    );
    if (age > STALE_READING_MS)
      lines.push(
        `  [warn] no reading for ${Math.round(age / 60_000)} minutes: the watchdog may not be running`,
      );
  } else lines.push("Last health reading: none yet");
  lines.push(`Restart ladder: ${s.ladder.rung} since ${s.ladder.since}`);
  lines.push(`Heart crashes: ${s.crashes}`);
  const steps = s.steps.slice(-STEPS_SHOWN);
  lines.push(steps.length > 0 ? "Last steps:" : "Last steps: none");
  for (const step of steps) lines.push(`  ${step.at}  ${step.kind}  ${step.detail}`);
  return lines.join("\n");
}

/** A backup of the state database, as `boros watchdog backups` lists it. */
export interface StateBackup {
  /** The file name, which `boros watchdog restore` takes. */
  name: string;
  kind: "daily" | "pre-update";
  at: Date;
  bytes: number;
}

/** The state database's backups under `<home>/backups`, newest first; other files are left out. */
export function listStateBackups(home: string): StateBackup[] {
  const dir = join(home, BACKUPS_DIR);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .flatMap((name): StateBackup[] => {
      const m = BACKUP_NAME.exec(name);
      if (!m) return [];
      const [, kind, date, hh, mm, ss, ms] = m;
      const at = new Date(`${date}T${hh}:${mm}:${ss}.${ms}Z`);
      if (Number.isNaN(at.getTime()) || (kind !== "daily" && kind !== "pre-update")) return [];
      try {
        return [{ name, kind, at, bytes: statSync(join(dir, name)).size }];
      } catch {
        // Pruned between the listing and the stat: it is no longer a backup.
        return [];
      }
    })
    .sort((a, b) => b.at.getTime() - a.at.getTime() || b.name.localeCompare(a.name));
}

const megabytes = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;

/** `boros watchdog backups`: one line per backup, newest first, with the name `boros watchdog restore` takes. */
export function formatStateBackups(home: string, backups: StateBackup[]): string {
  const dir = join(home, BACKUPS_DIR);
  if (backups.length === 0)
    return `No backups of the state database in ${dir} yet: the watchdog takes one a day, and boros one before each update.`;
  const lines = [`Backups of the state database in ${dir}, newest first:`];
  for (const b of backups)
    lines.push(`  ${b.name}  ${b.kind.padEnd(10)}  ${b.at.toISOString()}  ${megabytes(b.bytes)}`);
  lines.push(
    "Restore one with `boros watchdog restore <name>`: the watchdog stops the heart, swaps it in and starts it again.",
  );
  return lines.join("\n");
}

export interface RequestDeps {
  home: string;
  now: () => Date;
  sleep: (ms: number) => Promise<void>;
  /** How long to wait for the watchdog to take the request. */
  waitMs?: number;
}

/**
 * `boros watchdog restart`: leaves a request the watchdog takes on its next poll (every 5 seconds), then waits for it
 * to record the restart.
 */
export async function requestWatchdogRestart(d: RequestDeps): Promise<{ ok: boolean; text: string }> {
  return request(d, RESTART_REQUEST_FILE, (step) =>
    step.kind === "restart-requested"
      ? { ok: true, text: "the watchdog is restarting the heart (graceful restart)" }
      : null,
  );
}

/**
 * `boros watchdog rollback`: asks the watchdog to roll the running release back to the previous good tag through the
 * deploy guard (HEART-90), then waits for it to say it did or why it would not.
 */
export async function requestWatchdogRollback(d: RequestDeps): Promise<{ ok: boolean; text: string }> {
  return request(d, ROLLBACK_REQUEST_FILE, (step) => {
    if (step.kind === "rollback") return { ok: true, text: `the watchdog is rolling back: ${step.detail}` };
    if (step.kind === "rollback-refused") return { ok: false, text: step.detail };
    return null;
  });
}

/** How long `boros watchdog restore` waits: the watchdog may wait up to a minute for the heart to stop. */
const RESTORE_WAIT_MS = 120_000;

/**
 * `boros watchdog restore <name>`: asks the watchdog to put the named backup in place of the state database (it stops
 * the heart, swaps the backup in and starts the heart again), then waits for it to say it did or why it would not.
 * A name that is not one of the listed backups is refused here, before anything is asked.
 */
export async function requestWatchdogRestore(
  d: RequestDeps & { name: string },
): Promise<{ ok: boolean; text: string }> {
  const backups = listStateBackups(d.home);
  if (!backups.some((b) => b.name === d.name))
    return {
      ok: false,
      text: `no backup named ${JSON.stringify(d.name)} in ${join(d.home, BACKUPS_DIR)}: \`boros watchdog backups\` lists them`,
    };
  return request(
    { ...d, waitMs: d.waitMs ?? RESTORE_WAIT_MS },
    RESTORE_REQUEST_FILE,
    (step) => {
      if (step.kind === "database-restored" && step.detail.includes(d.name))
        return { ok: true, text: step.detail };
      if (step.kind === "restore-refused") return { ok: false, text: step.detail };
      return null;
    },
    d.name,
  );
}

/** Leaves a request file the watchdog takes on its next poll (every 5 seconds) and waits for the step it records. */
async function request(
  d: RequestDeps,
  file: string,
  answer: (step: WatchdogStatusView["steps"][number]) => { ok: boolean; text: string } | null,
  content?: string,
): Promise<{ ok: boolean; text: string }> {
  const dir = watchdogDir(d.home);
  if (!existsSync(dir))
    return { ok: false, text: "the watchdog is not installed: run `boros watchdog install` on macOS" };
  const asked = d.now();
  writeFileSync(join(dir, file), `${content ?? asked.toISOString()}\n`);
  const deadline = asked.getTime() + (d.waitMs ?? 15_000);
  while (d.now().getTime() < deadline) {
    for (const step of readWatchdogStatus(d.home)?.steps ?? []) {
      if (Date.parse(step.at) < asked.getTime() - 1000) continue;
      const done = answer(step);
      if (done) return done;
    }
    await d.sleep(500);
  }
  return {
    ok: false,
    text: `the watchdog did not take the request yet (is it running? \`launchctl print gui/<uid>/${WATCHDOG_LABEL}\`); it stays in ${dir}`,
  };
}
