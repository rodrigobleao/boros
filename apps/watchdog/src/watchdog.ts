import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { BACKUPS_DIR, backupDatabase, dailyBackupDue } from "./backup";
import { plistLogFiles } from "./brief";
import { type Cleanup, DISK_FLOOR_BYTES, type DiskWatch, diskWatch, formatBytes } from "./disk";
import type { HealthClient, HealthFacts } from "./health";
import { episodeId, heartLogFiles, type IncidentFile, logTail, writeIncidentFile } from "./incident-file";
import {
  type CommandOutcome,
  forcedRestart,
  gracefulRestart,
  type Launchctl,
  serviceParts,
  startService,
  stopService,
} from "./launchctl";
import {
  type AgentOp,
  DEFAULT_REPAIR_COMMAND,
  type Exec,
  exec,
  REPAIR_AFTER_MS,
  REPAIR_TIMEOUT_MS,
  RepairAgent,
} from "./repair";
import {
  appendToIncident,
  namedBackup,
  recordIncident,
  restoreBackup,
  restoreDatabase,
  stoppedIntegrityCheck,
} from "./restore";
import {
  blockedTags,
  CRASH_LOOP_CRASHES,
  CRASH_LOOP_WINDOW_MS,
  crashesSince,
  FRESH_DEPLOY_MS,
  type GitRunner,
  git,
  releaseTag,
  startRollback,
  takeRollbackRequest,
} from "./rollback";
import { type AgentRunner, credentialPaths, SANDBOX_EXEC, spawnRunner } from "./sandbox";
import {
  type Reading,
  type Rung,
  STEPS_KEPT,
  type Step,
  type StepKind,
  saveStatus,
  takeRestartRequest,
  takeRestoreRequest,
  type WatchdogStatus,
} from "./status";
import { type DataVolume, dataVolume } from "./volume";

/** A heart with no completed tick for this long is stuck. */
export const TICK_STALE_MS = 5 * 60_000;
/** How long a restart has to make the heart healthy before the next, stronger one. */
export const RUNG_WAIT_MS = 2 * 60_000;
/** After the forced restart failed too, how long before the ladder starts again from the graceful restart. */
export const GAVE_UP_RETRY_MS = 30 * 60_000;
/**
 * A heart that refuses connections (rather than not answering) may be restarting on its own, for an update or by
 * launchd: the ladder waits this long before it counts that as broken.
 */
export const UNREACHABLE_GRACE_MS = 60_000;
/** How often the heart's health is read. */
export const HEALTH_INTERVAL_MS = 30_000;
/**
 * After a rollback the heart's next boot runs the deploy guard, which checks out and installs the older release
 * before it exits: the ladder leaves the heart alone this long, so no restart kills the guard halfway.
 */
export const ROLLBACK_HOLD_MS = 10 * 60_000;
/** How often the watchdog tries again to mount a missing data volume. */
export const MOUNT_RETRY_MS = 5 * 60_000;
/** Under the disk floor, how long after a cleanup the watchdog cleans again. */
export const DISK_CLEAN_RETRY_MS = 10 * 60_000;
/** After a failed daily backup, how long before the next attempt. */
export const BACKUP_RETRY_MS = 60 * 60_000;
/** After a database repair (restored or not), how long before the watchdog tries again. */
export const DATABASE_REPAIR_RETRY_MS = 30 * 60_000;
/**
 * A ladder episode (one incident) ends once the heart was healthy this long after its last step: a heart that flaps
 * or crash-loops stays one incident.
 */
export const EPISODE_QUIET_MS = 30 * 60_000;
/** A heart start time that moved by more than this is a new process. */
const RESTART_SLACK_MS = 60_000;

export interface WatchdogDeps {
  now: () => Date;
  health: HealthClient;
  launchctl: Launchctl;
  /** The heart's launchd target (`gui/<uid>/dev.boros.heart`). */
  heartService: string;
  /** Never throws (notify.ts). */
  notify: (title: string, body: string) => Promise<void>;
  log: (line: string) => void;
  /** The volume the heart's boot step waits for, or null when it does not wait (HEART-73). */
  waitingFor: () => string | null;
  stateDir: string;
  status: WatchdogStatus;
  /** The boros state folder (deploy.json, release-blocked.json); by default the parent of `stateDir`. */
  home?: string;
  /** The release checkout the heart runs; by default `<home>/release`. */
  releaseDir?: string;
  /** Runs git in the release checkout (tests). */
  git?: GitRunner;
  /** The data folder's volume; by default the real one of `home`. */
  volume?: DataVolume;
  /** Free space and what the watchdog may free; by default the real disk of `home`. */
  disk?: DiskWatch;
  /**
   * The state database and the folder of its backups; by default `<home>/state.db` and `<home>/backups`. Null turns
   * the daily backup off.
   */
  backups?: { dbFile: string; dir: string } | null;
  /** The heart's launchd plist, to load it again after stopping it; by default `~/Library/LaunchAgents/<label>.plist`. */
  heartPlist?: string;
  /** Waits (tests pass a fake one). */
  sleep?: (ms: number) => Promise<void>;
  /** The last rung, the repair agent (repair.ts); null turns it off. Every field has a real default. */
  repair?: RepairOptions | null;
  /** The heart's logs whose tail goes in an incident file; by default those its launchd plist names. */
  logFiles?: string[];
}

export interface RepairOptions {
  /** The agent's command; Claude Code headless by default (DEFAULT_REPAIR_COMMAND). */
  command?: string[];
  runner?: AgentRunner;
  /** Runs git and gh outside the sandbox. */
  exec?: Exec;
  sandboxExec?: string;
  /** The boros checkout the agent's working copy is cloned from; the release checkout by default. */
  repoDir?: string;
  /** Logs whose masked tails the brief carries; the heart's launchd logs by default, plus `watchdogLog`. */
  logFiles?: () => string[];
  /** The watchdog's own log, added to the brief. */
  watchdogLog?: string;
  /** Secret values to mask (CLI token, VAPID private key). */
  secrets?: () => string[];
  /** Paths the agent may never read, besides the user's credentials. */
  deniedReads?: string[];
  /** The environment the agent's is picked from; the watchdog's own by default. */
  env?: NodeJS.ProcessEnv;
}

type Assessment =
  | { state: "healthy"; detail: string }
  | { state: "waiting"; detail: string }
  | { state: "unhealthy"; detail: string; urgent: boolean };

const minutes = (ms: number) => Math.round(ms / 60_000);

/** Supervises the heart: reads its health, climbs the restart ladder and records every step. */
export class Watchdog {
  private nextCheck = 0;
  private unreachableSince: number | null = null;
  /** Set when the watchdog restarted the heart: the next new heart process is not a crash. */
  private restartOrdered = false;
  /** The last reading's state, so the log only says when it changes. */
  private previousState: Reading["state"] | null = null;
  /** Until when the ladder leaves the heart alone after a rollback (epoch ms). */
  private holdUntil = 0;
  /** The data volume while it is missing, and when to try to mount it again (epoch ms). */
  private missingVolume: { volume: string; nextMount: number } | null = null;
  /** Under the disk floor: when the watchdog cleans again (epoch ms). Null above the floor. */
  private diskLow: { nextClean: number } | null = null;
  private readonly volume: DataVolume;
  private readonly disk: DiskWatch;
  /** When the next daily backup may be tried (epoch ms); moved on by a failed attempt. */
  private nextBackupTry = 0;
  /** When the next database repair may be tried (epoch ms). */
  private nextDatabaseRepair = 0;
  /** The last rung; null when it is turned off. */
  private readonly repair: RepairAgent | null;
  /** Whether a repair a previous watchdog process left running was finished. */
  private repairRecovered = false;
  /** The ladder episode under way: one incident file from its first step until the heart is healthy again. */
  private episode: { id: string; at: string; kind: StepKind; steps: Step[] } | null = null;

  constructor(private readonly d: WatchdogDeps) {
    const home = d.home ?? dirname(d.stateDir);
    this.volume = d.volume ?? dataVolume(home);
    this.disk = d.disk ?? diskWatch(home);
    this.repair = d.repair === null ? null : this.repairAgent(d.repair ?? {}, home);
  }

  private repairAgent(o: RepairOptions, home: string): RepairAgent {
    const repoDir = o.repoDir ?? this.d.releaseDir ?? join(home, "release");
    const run = this.d.git;
    return new RepairAgent({
      now: this.d.now,
      log: this.d.log,
      tell: (title, body) => this.tell(title, body),
      stateDir: this.d.stateDir,
      repoDir,
      command: o.command ?? DEFAULT_REPAIR_COMMAND,
      runner: o.runner ?? spawnRunner,
      exec: o.exec ?? exec,
      sandboxExec: o.sandboxExec ?? SANDBOX_EXEC,
      logFiles:
        o.logFiles ??
        (() => [...plistLogFiles(this.heartPlist()), ...(o.watchdogLog ? [o.watchdogLog] : [])]),
      secrets: o.secrets ?? (() => []),
      deniedReads: [...credentialPaths(), ...(o.deniedReads ?? [])],
      env: o.env ?? process.env,
      versions: () => versionHistory(this.d.status, home, repoDir, run),
      operation: (op) => this.agentOperation(op),
      status: this.d.status,
      save: () => this.save(),
    });
  }

  private heartPlist(): string {
    return (
      this.d.heartPlist ??
      join(homedir(), "Library", "LaunchAgents", `${serviceParts(this.d.heartService).label}.plist`)
    );
  }

  status(): WatchdogStatus {
    return this.d.status;
  }

  /**
   * One poll: a rollback asked by `boros watchdog rollback`, a restore asked by `boros watchdog restore`, a restart
   * asked by `boros watchdog restart`, then the health check when it is due, and the daily backup of the state
   * database when it is due.
   */
  async poll(): Promise<void> {
    // Everything else reads or writes the data folder: with its volume missing it would create folders on the path.
    if (await this.watchVolume()) return;
    await this.pollRepair();
    if (takeRollbackRequest(this.d.stateDir)) await this.requestedRollback();
    const restore = takeRestoreRequest(this.d.stateDir);
    if (restore !== null) await this.requestedRestore(restore);
    if (takeRestartRequest(this.d.stateDir)) await this.requestedRestart();
    if (this.d.now().getTime() >= this.nextCheck) await this.check();
    this.dailyBackup();
  }

  /**
   * Backs up the state database when no daily backup was taken in the last day (backup.ts keeps the last 7). A
   * missing database (a volume not mounted yet, a fresh install) is skipped quietly; a failure is logged and tried
   * again after BACKUP_RETRY_MS.
   */
  dailyBackup(): void {
    const where = this.backupPaths();
    const now = this.d.now();
    if (!where || now.getTime() < this.nextBackupTry) return;
    if (!existsSync(where.dbFile) || !dailyBackupDue(where.dir, now)) return;
    try {
      const backup = backupDatabase({ ...where, kind: "daily", now });
      this.d.log(`backed up the state database to ${backup.file}`);
    } catch (e) {
      this.nextBackupTry = now.getTime() + BACKUP_RETRY_MS;
      this.d.log(
        `daily backup failed, next try in ${minutes(BACKUP_RETRY_MS)} minutes: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  private backupPaths(): { dbFile: string; dir: string } | null {
    if (this.d.backups !== undefined) return this.d.backups;
    const home = this.d.home ?? dirname(this.d.stateDir);
    return { dbFile: join(home, "state.db"), dir: join(home, BACKUPS_DIR) };
  }

  /**
   * The heart cannot write its state database: stops it, checks the stopped database and, when it is corrupt, moves
   * it aside (with its -wal and -shm) and restores the newest backup that passes the integrity check (restore.ts),
   * then starts the heart again and notifies. With no good backup the database stays as it is and an incident is
   * recorded. Tried again at most every DATABASE_REPAIR_RETRY_MS.
   */
  private async repairDatabase(error: string | null, now: Date): Promise<void> {
    const where = this.backupPaths();
    if (!where) return;
    this.nextDatabaseRepair = now.getTime() + DATABASE_REPAIR_RETRY_MS;
    const why = `the heart cannot write its state database${error ? ` (${error})` : ""}`;
    this.d.log(`${why}: stopping the heart to check the database`);
    const sleep = this.d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    const stopped = await stopService(this.d.launchctl, this.d.heartService, sleep);
    this.restartOrdered = true;
    if (!stopped.ok) {
      await this.startHeart();
      await this.repairFailed(
        `the watchdog could not stop the heart to check its state database (${stopped.detail}): ${why}`,
        now,
      );
      return;
    }
    let check: ReturnType<typeof stoppedIntegrityCheck>;
    try {
      check = stoppedIntegrityCheck(where.dbFile);
    } catch (e) {
      // Copying the database for the check can fail (a full disk): the heart must never stay stopped.
      const started = await this.startHeart();
      await this.repairFailed(
        `the watchdog could not check the stopped state database (${e instanceof Error ? e.message : String(e)}), so it restored nothing and started the heart again${started}: ${why}`,
        now,
      );
      return;
    }
    if (check.ok) {
      const started = await this.startHeart();
      await this.step(
        "database-intact",
        `${why}, but the stopped database passes the integrity check: the heart was restarted without a restore${started}`,
        true,
      );
      return;
    }
    let outcome: ReturnType<typeof restoreDatabase>;
    try {
      outcome = restoreDatabase({ dbFile: where.dbFile, backupsDir: where.dir, now });
    } catch (e) {
      await this.startHeart();
      await this.repairFailed(
        `restoring the state database failed (${e instanceof Error ? e.message : String(e)}): ${why} and its integrity check fails (${check.detail})`,
        now,
      );
      return;
    }
    const rejected = outcome.rejected.map((r) => `${basename(r.file)}: ${r.detail}`).join("; ");
    if (!outcome.restored) {
      await this.startHeart();
      await this.repairFailed(
        `no backup of the state database passes the integrity check, so the database is left as it is: ${why} and its integrity check fails (${check.detail}). Backups: ${rejected || "none"}`,
        now,
      );
      return;
    }
    const started = await this.startHeart();
    const aside = outcome.corrupt[0] ? basename(outcome.corrupt[0]) : "";
    await this.step(
      "database-restored",
      `restored the state database from the backup ${basename(outcome.backup.file)}: ${why} and its integrity check fails (${check.detail}). The corrupt copy is kept as ${aside}${rejected ? `; newer backups that failed the check: ${rejected}` : ""}${started}`,
      true,
    );
  }

  /**
   * `boros watchdog restore <name>`: checks the named backup, stops the heart, puts the backup in place of the state
   * database (the replaced one is kept as `state.replaced-<time>.db`), starts the heart again and notifies. A backup
   * that is missing or fails the integrity check is refused before the heart is stopped.
   */
  private async requestedRestore(name: string, asker = "boros watchdog restore"): Promise<void> {
    const now = this.d.now();
    const where = this.backupPaths();
    const asked =
      asker === "boros watchdog restore"
        ? `boros watchdog restore ${name || "(no backup named)"}`
        : `${asker} (restore ${name})`;
    if (!where) {
      await this.step("restore-refused", `${asked}: this watchdog has no state database to restore`, false);
      return;
    }
    const found = namedBackup(where.dir, name);
    if (!found.ok) {
      await this.step("restore-refused", `${asked}: ${found.detail}`, false);
      return;
    }
    this.d.log(`${asked}: stopping the heart to restore ${found.backup.file}`);
    const sleep = this.d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    const stopped = await stopService(this.d.launchctl, this.d.heartService, sleep);
    this.restartOrdered = true;
    // Give the heart its time to come back before the next reading.
    this.nextCheck = now.getTime() + HEALTH_INTERVAL_MS;
    if (!stopped.ok) {
      const started = await this.startHeart();
      await this.step(
        "restore-refused",
        `${asked}: the watchdog could not stop the heart (${stopped.detail}), so it restored nothing${started}`,
        false,
      );
      return;
    }
    let replaced: string[];
    try {
      replaced = restoreBackup({ dbFile: where.dbFile, backup: found.backup, now });
    } catch (e) {
      const started = await this.startHeart();
      await this.step(
        "restore-refused",
        `${asked}: ${e instanceof Error ? e.message : String(e)}; the database is left as it was${started}`,
        false,
      );
      return;
    }
    const started = await this.startHeart();
    const kept = replaced[0] ? `; the database it replaced is kept as ${basename(replaced[0])}` : "";
    await this.step(
      "database-restored",
      `restored the state database from the backup ${name}, asked by ${asker}${kept}${started}`,
      true,
    );
  }

  /** Loads the heart again after the watchdog stopped it (repair or restore); a note for the step when it failed, else "". */
  private async startHeart(): Promise<string> {
    const outcome = await startService(this.d.launchctl, this.d.heartService, this.heartPlist());
    return outcome.ok ? "" : ` (starting the heart again failed: ${outcome.detail})`;
  }

  /** Records the incident for the heart to file as a card, then the step, and notifies. */
  private async repairFailed(detail: string, now: Date): Promise<void> {
    try {
      const file = recordIncident(this.d.stateDir, {
        at: now.toISOString(),
        kind: "database-restore-failed",
        detail,
      });
      this.d.log(`incident recorded in ${file}`);
    } catch (e) {
      this.d.log(`cannot record the incident: ${e instanceof Error ? e.message : String(e)}`);
    }
    await this.step("database-restore-failed", detail, true);
  }

  /** Reads the heart's health once and acts on it. */
  async check(): Promise<void> {
    const now = this.d.now();
    this.nextCheck = now.getTime() + HEALTH_INTERVAL_MS;
    const result = await this.d.health();
    const assessment = result.ok ? this.assess(result.facts, now) : this.failure(result.error, now);
    if (result.ok) {
      this.unreachableSince = null;
      this.observeVersion(result.facts.version, now);
      if (await this.noticeRestart(result.facts, now)) await this.crashLoopRollback(now);
    }
    this.d.status.lastReading = reading(now, assessment, result.ok ? result.facts : null);
    if (assessment.state !== this.previousState)
      this.d.log(`heart ${assessment.state}: ${assessment.detail}`);
    this.previousState = assessment.state;
    const database = result.ok ? result.facts.database : undefined;
    if (database?.writable === false && now.getTime() >= this.nextDatabaseRepair) {
      await this.repairDatabase(database.error, now);
      this.save();
      return;
    }
    await this.climb(assessment, now);
    await this.watchDisk(now);
    this.save();
  }

  /**
   * True while the data folder's volume is missing: the watchdog notifies once, tries to mount the known disk image
   * every MOUNT_RETRY_MS, and does nothing else (no status, no rollback, no request taken), so nothing is ever created
   * on the missing path.
   */
  private async watchVolume(): Promise<boolean> {
    const now = this.d.now().getTime();
    const volume = this.volume.missing();
    if (volume === null) return this.volumeBack();
    if (this.missingVolume?.volume !== volume) {
      this.missingVolume = { volume, nextMount: now };
      const image = this.volume.image(volume);
      const how = image ? `the disk image ${image}` : `${volume} by name (no disk image known)`;
      const detail = `the data volume ${volume} is not mounted: the watchdog tries to mount ${how} every ${minutes(MOUNT_RETRY_MS)} minutes and leaves the heart alone until it is back`;
      this.d.log(detail);
      await this.tell("boros watchdog: the data volume is missing", detail);
    }
    if (now >= this.missingVolume.nextMount) {
      this.missingVolume.nextMount = now + MOUNT_RETRY_MS;
      const image = this.volume.image(volume);
      const outcome = await this.volume.mount(volume, image);
      this.d.log(
        outcome.ok
          ? `mounted ${image ?? volume}${outcome.detail ? `: ${outcome.detail}` : ""}`
          : `cannot mount ${image ?? volume}: ${outcome.detail}`,
      );
    }
    return this.volume.missing() === null ? this.volumeBack() : true;
  }

  /** The data volume is mounted: says so when it was missing. Always false (nothing is missing). */
  private volumeBack(): false {
    if (this.missingVolume) this.d.log(`the data volume ${this.missingVolume.volume} is mounted again`);
    this.missingVolume = null;
    return false;
  }

  /**
   * Under DISK_FLOOR_BYTES free, deletes the temporary folders of ended sessions (nothing else) and notifies what it
   * freed; then waits DISK_CLEAN_RETRY_MS before it cleans again. With nothing to free it says so once per stretch
   * under the floor.
   */
  private async watchDisk(now: Date): Promise<void> {
    const free = this.disk.free();
    if (free === null) return;
    if (free >= DISK_FLOOR_BYTES) {
      if (this.diskLow) this.d.log(`free disk back above the floor: ${formatBytes(free)}`);
      this.diskLow = null;
      return;
    }
    const first = this.diskLow === null;
    if (this.diskLow && now.getTime() < this.diskLow.nextClean) return;
    this.diskLow = { nextClean: now.getTime() + DISK_CLEAN_RETRY_MS };
    const result: Cleanup = await this.disk.clean();
    for (const problem of result.problems) this.d.log(`disk cleanup: ${problem}`);
    const floor = formatBytes(DISK_FLOOR_BYTES);
    if (result.freed.length === 0) {
      const detail = `only ${formatBytes(free)} free on the data folder's disk (floor ${floor}), and no temporary folder of an ended session to delete`;
      this.d.log(detail);
      if (first) await this.tell("boros watchdog: the disk is full", detail);
      return;
    }
    const bytes = result.freed.reduce((sum, f) => sum + f.bytes, 0);
    const after = this.disk.free();
    const detail = `freed ${formatBytes(bytes)} under the disk floor (${floor}): deleted ${result.freed.length} temporary folder${result.freed.length === 1 ? "" : "s"} of ended sessions${after === null ? "" : `; ${formatBytes(after)} free now`}`;
    this.d.log(`${detail} (${result.freed.map((f) => f.path).join(", ")})`);
    await this.tell("boros watchdog: disk space freed", detail);
  }

  /** Notifies the user; a failed notification is logged and changes nothing. */
  private async tell(title: string, body: string): Promise<void> {
    try {
      await this.d.notify(title, body);
    } catch (e) {
      this.d.log(`notifying failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  private assess(facts: HealthFacts, now: Date): Assessment {
    const deadline = facts.update.drainDeadline ? Date.parse(facts.update.drainDeadline) : null;
    if (facts.update.state === "updating" && (deadline === null || now.getTime() < deadline + TICK_STALE_MS))
      return { state: "healthy", detail: `updating (version ${facts.version})` };
    const since = facts.lastTickAt
      ? now.getTime() - Date.parse(facts.lastTickAt)
      : facts.uptimeSeconds * 1000;
    if (since >= TICK_STALE_MS)
      return {
        state: "unhealthy",
        detail: facts.lastTickAt
          ? `no tick for ${minutes(since)} minutes`
          : `no tick since it started ${minutes(since)} minutes ago`,
        urgent: true,
      };
    return { state: "healthy", detail: `version ${facts.version}, up ${Math.round(facts.uptimeSeconds)} s` };
  }

  private failure(error: string, now: Date): Assessment {
    const volume = this.d.waitingFor();
    if (volume) {
      this.unreachableSince = null;
      return { state: "waiting", detail: `the heart waits for its volume ${volume}` };
    }
    // Not answering within the timeout is a hung heart; a refused connection may be a heart restarting by itself.
    const timedOut = /did not answer within/.test(error);
    this.unreachableSince ??= now.getTime();
    const urgent = timedOut || now.getTime() - this.unreachableSince >= UNREACHABLE_GRACE_MS;
    return { state: "unhealthy", detail: error, urgent };
  }

  /**
   * A heart process the watchdog did not restart, whose last exit was an error, is a crash. True when it recorded one.
   */
  private async noticeRestart(facts: HealthFacts, now: Date): Promise<boolean> {
    const startedAt = now.getTime() - facts.uptimeSeconds * 1000;
    const previous = this.d.status.heartStartedAt ? Date.parse(this.d.status.heartStartedAt) : null;
    this.d.status.heartStartedAt = new Date(startedAt).toISOString();
    if (previous === null || startedAt - previous <= RESTART_SLACK_MS) return false;
    if (this.restartOrdered) {
      this.restartOrdered = false;
      return false;
    }
    const exit = lastExit(await this.d.launchctl(["print", this.d.heartService]));
    if (exit === null) {
      this.d.log("the heart restarted without the watchdog (clean exit or unknown)");
      return false;
    }
    this.d.status.crashes += 1;
    this.record("crash", `the heart restarted after ${exit} (crash ${this.d.status.crashes})`, "opens");
    return true;
  }

  /**
   * Remembers which version the heart runs and since when. The first version a watchdog without a record sees was
   * deployed at an unknown time, so it is never taken for a fresh deploy.
   */
  private observeVersion(version: string, now: Date): void {
    if (version === "unknown") return;
    const seen = this.d.status.release;
    if (seen?.version === version) return;
    this.d.status.release = {
      version,
      since: seen ? now.toISOString() : null,
      previous: seen ? seen.version : null,
    };
    if (seen) this.d.log(`the heart now runs ${version} (was ${seen.version})`);
  }

  /**
   * CRASH_LOOP_CRASHES crashes within CRASH_LOOP_WINDOW_MS of a release deployed less than FRESH_DEPLOY_MS ago: back
   * to the previous good release. Only crashes of this version count (those since it was first seen).
   */
  private async crashLoopRollback(now: Date): Promise<void> {
    const seen = this.d.status.release;
    const tag = releaseTag(seen?.version);
    if (!seen || !tag || seen.since === null) return;
    const since = Date.parse(seen.since);
    if (now.getTime() - since >= FRESH_DEPLOY_MS) return;
    const crashes = crashesSince(this.d.status.steps, Math.max(since, now.getTime() - CRASH_LOOP_WINDOW_MS));
    if (crashes < CRASH_LOOP_CRASHES) return;
    await this.rollBack(
      tag,
      `crashed ${crashes} times within ${minutes(CRASH_LOOP_WINDOW_MS)} minutes, ${minutes(now.getTime() - since)} minutes after it was deployed`,
      now,
      "automatic",
    );
  }

  private async requestedRollback(asker = "boros watchdog rollback"): Promise<void> {
    const now = this.d.now();
    const version = this.d.status.release?.version ?? this.d.status.lastReading?.version ?? null;
    const tag = releaseTag(version);
    if (!tag) {
      await this.step(
        "rollback-refused",
        `${asker}: the heart does not run a release (${version ?? "version unknown"})`,
        false,
        "joins",
      );
      this.save();
      return;
    }
    const why =
      asker === "boros watchdog rollback"
        ? "was rolled back by hand (boros watchdog rollback)"
        : `was rolled back, asked by ${asker}`;
    await this.rollBack(tag, why, now, "requested", asker);
    this.save();
  }

  /**
   * Rolls `tag` back through the deploy guard (rollback.ts), then restarts the heart so its next boot runs the guard.
   * An automatic rollback the guard or an earlier rollback already took care of is only logged.
   */
  private async rollBack(
    tag: string,
    why: string,
    now: Date,
    mode: "automatic" | "requested",
    asker = "boros watchdog rollback",
  ): Promise<void> {
    const home = this.d.home ?? dirname(this.d.stateDir);
    const result = startRollback({
      home,
      repoDir: this.d.releaseDir ?? join(home, "release"),
      failing: tag,
      seenPrevious: this.d.status.release?.previous ?? null,
      reason: why,
      now,
      ...(this.d.git ? { git: this.d.git } : {}),
    });
    if (!result.ok) {
      if (mode === "requested")
        await this.step("rollback-refused", `${asker} of ${tag}: ${result.why}`, false, "joins");
      else this.d.log(`no rollback of ${tag} (${why}): ${result.why}`);
      return;
    }
    const outcome = await gracefulRestart(this.d.launchctl, this.d.heartService);
    this.restartOrdered = true;
    this.holdUntil = now.getTime() + ROLLBACK_HOLD_MS;
    const failed = outcome.ok ? "" : ` (launchctl kickstart failed: ${outcome.detail})`;
    await this.step(
      "rollback",
      `${tag} ${why}: boros goes back to ${result.target}. ${tag} is blocked, and the heart restarts on the older release${failed}`,
      true,
      mode === "automatic" ? "opens" : "joins",
    );
    this.setRung("graceful", now, "requested");
  }

  private async climb(a: Assessment, now: Date): Promise<void> {
    const { ladder } = this.d.status;
    const waited = now.getTime() - Date.parse(ladder.since);
    if (a.state === "waiting") return;
    // The rollback restarted the heart: readings until the hold ends may still be the release it rolls back.
    if (now.getTime() < this.holdUntil) return;
    if (a.state === "healthy") {
      this.d.status.incident = null;
      const last = this.episode?.steps.at(-1);
      if (last && ladder.rung === "idle" && now.getTime() - Date.parse(last.at) >= EPISODE_QUIET_MS)
        this.episode = null;
      if (ladder.rung !== "idle") {
        const quiet = ladder.reason === "requested" && ladder.rung === "graceful";
        await this.step("healthy-again", `the heart is healthy again (${a.detail})`, !quiet, "joins");
        this.setRung("idle", now, "unhealthy");
      }
      return;
    }
    switch (ladder.rung) {
      case "idle":
        if (a.urgent) await this.restart("graceful", `the heart is unhealthy: ${a.detail}`, now, "unhealthy");
        return;
      case "graceful":
        if (waited >= RUNG_WAIT_MS)
          await this.restart(
            "forced",
            `still unhealthy ${minutes(waited)} minutes after a graceful restart: ${a.detail}`,
            now,
            ladder.reason,
          );
        return;
      case "forced":
        if (waited >= RUNG_WAIT_MS) {
          await this.step(
            "gave-up",
            `still unhealthy ${minutes(waited)} minutes after a forced restart: ${a.detail}. The watchdog tries again in ${minutes(GAVE_UP_RETRY_MS)} minutes`,
            true,
            "opens",
          );
          this.setRung("gave-up", now, ladder.reason);
        }
        return;
      case "gave-up":
        if (waited >= GAVE_UP_RETRY_MS)
          await this.restart("graceful", `still unhealthy: ${a.detail}`, now, "unhealthy");
        else if (waited >= REPAIR_AFTER_MS) await this.lastRung(a.detail, waited, now);
        return;
    }
  }

  private async requestedRestart(asker = "boros watchdog restart"): Promise<void> {
    const now = this.d.now();
    await this.step("restart-requested", `${asker} asked for a restart`, false, "joins");
    await this.restart("graceful", `asked by ${asker}`, now, "requested");
    // Give the heart its time to come back before the next reading.
    this.nextCheck = now.getTime() + HEALTH_INTERVAL_MS;
    this.save();
  }

  private async restart(
    rung: "graceful" | "forced",
    why: string,
    now: Date,
    reason: "unhealthy" | "requested",
  ): Promise<void> {
    const outcome: CommandOutcome =
      rung === "graceful"
        ? await gracefulRestart(this.d.launchctl, this.d.heartService)
        : await forcedRestart(this.d.launchctl, this.d.heartService);
    this.restartOrdered = true;
    const command = rung === "graceful" ? "launchctl kickstart" : "launchctl kickstart -k";
    const result = outcome.ok ? "" : ` (${command} failed: ${outcome.detail})`;
    const notified = reason === "unhealthy" || rung === "forced";
    await this.step(
      rung === "graceful" ? "graceful-restart" : "forced-restart",
      `${rung} restart of the heart: ${why}${result}`,
      notified,
      // A restart the user asked for is no incident, unless it did not help and the ladder had to force one.
      reason === "unhealthy" || rung === "forced" ? "opens" : "joins",
    );
    this.setRung(rung, now, reason);
  }

  private setRung(rung: Rung, now: Date, reason: "unhealthy" | "requested"): void {
    this.d.status.ladder = { rung, since: now.toISOString(), reason };
    // The ladder leaving idle opens an incident (a watchdog restarted mid-incident keeps the one it had).
    if (rung !== "idle") this.d.status.incident ??= { since: now.toISOString(), repairedAt: null };
  }

  /**
   * Answers the repair agent's operations and finishes it once it ended; first finishes a repair a previous watchdog
   * process left running.
   */
  private async pollRepair(): Promise<void> {
    if (!this.repair) return;
    if (!this.repairRecovered) {
      this.repairRecovered = true;
      await this.repair.recover();
    }
    await this.repair.poll();
  }

  /** Resolves once the running repair agent's process ended (tests); the next poll handles its end. */
  async repairSettled(): Promise<void> {
    await this.repair?.settled();
  }

  /**
   * The last rung: the heart is still unhealthy REPAIR_AFTER_MS after the ladder gave up. Records the incident and
   * starts one repair agent for it; never a second one for the same incident, never two at once.
   */
  private async lastRung(detail: string, waited: number, now: Date): Promise<void> {
    const incident = this.d.status.incident;
    if (!this.repair || !incident || incident.repairedAt !== null || this.repair.running()) return;
    incident.repairedAt = now.toISOString();
    const steps = this.d.status.steps
      .filter((s) => Date.parse(s.at) >= Date.parse(incident.since))
      .map((s) => `${s.at} ${s.kind}: ${s.detail}`);
    let file: string;
    try {
      file = recordIncident(this.d.stateDir, {
        at: now.toISOString(),
        kind: "heart-unhealthy",
        detail: `the heart is still unhealthy ${minutes(waited)} minutes after the restart ladder gave up (${detail}); unhealthy since ${incident.since}. Ladder steps: ${steps.join(" | ")}`,
        // The heart waits for the agent's report before it files the incident (appendToIncident clears this).
        repairing: now.toISOString(),
      });
    } catch (e) {
      await this.step(
        "repair-refused",
        `no repair agent: the incident cannot be recorded (${e instanceof Error ? e.message : String(e)})`,
        true,
      );
      return;
    }
    const started = await this.repair.start(file);
    if (started.ok) {
      await this.step(
        "repair-started",
        `the heart is still unhealthy ${minutes(waited)} minutes after the ladder gave up (${detail}): a sandboxed repair agent works on the fix branch ${started.branch} for at most ${minutes(REPAIR_TIMEOUT_MS)} minutes`,
        true,
        "joins",
      );
      return;
    }
    try {
      appendToIncident(file, { problem: `the repair agent could not start: ${started.why}` });
    } catch (e) {
      this.d.log(`cannot append to ${file}: ${e instanceof Error ? e.message : String(e)}`);
    }
    await this.step("repair-refused", `the repair agent could not start: ${started.why}`, true, "joins");
  }

  /** One of the watchdog's operations, asked by the repair agent; the text it answers. */
  private async agentOperation(op: AgentOp): Promise<string> {
    const asker = "the repair agent";
    const last = () => this.d.status.steps.at(-1)?.detail ?? "done";
    switch (op.op) {
      case "status":
        return JSON.stringify(this.d.status, null, 2);
      case "restart":
        await this.requestedRestart(asker);
        return last();
      case "rollback":
        await this.requestedRollback(asker);
        return last();
      case "restore":
        await this.requestedRestore(op.name, asker);
        this.save();
        return last();
      case "cleanup": {
        const result = await this.disk.clean();
        const bytes = result.freed.reduce((sum, f) => sum + f.bytes, 0);
        const text = `deleted ${result.freed.length} temporary folder${result.freed.length === 1 ? "" : "s"} of ended sessions (${formatBytes(bytes)})${result.problems.length ? `; problems: ${result.problems.join("; ")}` : ""}`;
        this.d.log(`cleanup asked by the repair agent: ${text}`);
        return text;
      }
    }
  }

  private record(kind: StepKind, detail: string, incident: EpisodeRole = "none"): Step {
    const step: Step = { at: this.d.now().toISOString(), kind, detail };
    this.d.status.steps = [...this.d.status.steps, step].slice(-STEPS_KEPT);
    this.d.log(`${kind}: ${detail}`);
    this.episodeStep(step, incident);
    return step;
  }

  /**
   * Every step of the ladder for an unhealthy heart goes in the incident file of its episode (HEART-172), rewritten
   * at each step with the time, the steps taken, the heart's masked log tail and the versions. A step the user asked
   * for, or the heart being healthy again (`joins`), only joins an episode under way; the episode ends once the heart
   * stayed healthy EPISODE_QUIET_MS after its last step (climb). The database repair records its own incident
   * (restore.ts) and stays out of episodes. Never throws.
   */
  private episodeStep(step: Step, role: EpisodeRole): void {
    if (role === "none") return;
    if (!this.episode) {
      if (role !== "opens") return;
      this.episode = { id: episodeId(step), at: step.at, kind: step.kind, steps: [] };
    }
    const episode = this.episode;
    episode.steps.push(step);
    const release = this.d.status.release;
    const incident: IncidentFile = {
      version: 1,
      source: "watchdog",
      id: episode.id,
      at: episode.at,
      updatedAt: step.at,
      kind: episode.kind,
      steps: [...episode.steps],
      logTail: logTail(this.d.logFiles ?? heartLogFiles(this.heartPlist())),
      versions: {
        heart: release?.version ?? this.d.status.lastReading?.version ?? null,
        previousHeart: release?.previous ?? null,
        node: process.version,
      },
    };
    try {
      writeIncidentFile(this.d.stateDir, incident);
    } catch (e) {
      this.d.log(`cannot write the incident file: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /** Records a step in the status and the log, and tells the user when `notified`. */
  private async step(
    kind: StepKind,
    detail: string,
    notified: boolean,
    incident: EpisodeRole = "none",
  ): Promise<void> {
    this.record(kind, detail, incident);
    this.save();
    // A failed notification never stops the ladder.
    if (notified) await this.tell(TITLES[kind], detail);
  }

  private save(): void {
    try {
      saveStatus(this.d.stateDir, this.d.status);
    } catch (e) {
      this.d.log(`cannot write the status: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}

/**
 * What a step does to the ladder's incident episode: `opens` one (or joins the one under way), `joins` one under way
 * only, or `none`: stays out.
 */
type EpisodeRole = "opens" | "joins" | "none";

const TITLES: Record<StepKind, string> = {
  "graceful-restart": "boros watchdog: restarting the heart",
  "forced-restart": "boros watchdog: forcing a heart restart",
  "gave-up": "boros watchdog: the heart does not recover",
  "healthy-again": "boros watchdog: the heart is healthy again",
  "restart-requested": "boros watchdog: restart requested",
  crash: "boros watchdog: the heart crashed",
  rollback: "boros watchdog: rolling back a release",
  "rollback-refused": "boros watchdog: no rollback",
  "database-restored": "boros watchdog: state database restored",
  "database-restore-failed": "boros watchdog: the state database cannot be restored",
  "database-intact": "boros watchdog: the state database was not writable",
  "restore-refused": "boros watchdog: no restore",
  "repair-started": "boros watchdog: a repair agent is working on the heart",
  "repair-refused": "boros watchdog: no repair agent",
};

/** The versions for the repair agent's brief: what the watchdog saw, blocked tags, release tags, main's commits. */
export function versionHistory(
  status: WatchdogStatus,
  home: string,
  repoDir: string,
  run: GitRunner = git,
): string {
  const seen = status.release;
  const lines = [
    `running: ${seen?.version ?? status.lastReading?.version ?? "unknown"}${seen?.since ? ` (since ${seen.since})` : ""}`,
    `before it: ${seen?.previous ?? "unknown"}`,
    `blocked releases: ${blockedTags(home).join(", ") || "none"}`,
    "",
    "release tags (newest first):",
    ...(run(repoDir, ["tag", "--list", "v*", "--sort=-v:refname"]) ?? "(cannot read the tags)")
      .split("\n")
      .slice(0, 10),
    "",
    "main (newest first):",
    run(repoDir, ["log", "--oneline", "-15", "refs/remotes/origin/main"]) ?? "(cannot read main)",
  ];
  return lines.join("\n");
}

function reading(now: Date, a: Assessment, facts: HealthFacts | null): Reading {
  return {
    at: now.toISOString(),
    state: a.state,
    detail: a.detail,
    version: facts?.version ?? null,
    uptimeSeconds: facts?.uptimeSeconds ?? null,
    lastTickAt: facts?.lastTickAt ?? null,
  };
}

/**
 * How the heart's previous process ended, from `launchctl print`, when it was an error: a non-zero exit code or a
 * terminating signal. Null for a clean exit or when launchctl cannot say.
 */
export function lastExit(print: CommandOutcome): string | null {
  if (!print.ok) return null;
  const signal = print.detail.match(/last terminating signal = ([^\n]+)/)?.[1]?.trim();
  if (signal) return `signal ${signal}`;
  const code = print.detail.match(/last exit code = (-?\d+)/)?.[1];
  if (code !== undefined && code !== "0") return `exit code ${code}`;
  return null;
}
