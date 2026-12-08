import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { z } from "zod";
import type { Db } from "../db/database";
import { expandHome } from "../paths";

/**
 * The state database's replica on another disk (ADR 0047): a consistent copy refreshed a few seconds after every
 * change, restored by itself at boot when state.db is gone, plus one VACUUM INTO snapshot a day.
 */

/** The replica of state.db inside the replica folder. */
export const REPLICA_FILE = "state.db";
/** When the replica was last refreshed: `{ "replicatedAt": ISO, "source": path }`. */
export const STATUS_FILE = "replica.json";
/** Daily snapshots, named state-YYYY-MM-DD.db. */
export const SNAPSHOTS_DIR = "snapshots";

const SNAPSHOT_NAME = /^state-(\d{4}-\d{2}-\d{2})\.db$/;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface ReplicaStatus {
  replicatedAt: string;
  source: string;
}

export interface ReplicaLog {
  info(msg: string): void;
  error(msg: string): void;
}

/** The local calendar day of a date, as YYYY-MM-DD. */
function day(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** Writes a file atomically: a reader sees the old content or the new one, never half of it. */
function writeAtomic(file: string, content: string): void {
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, content);
  renameSync(tmp, file);
}

const ReplicaStatusSchema = z.object({
  replicatedAt: z.iso.datetime(),
  source: z.string().default(""),
});

export function readStatus(dir: string): ReplicaStatus | null {
  const file = join(dir, STATUS_FILE);
  if (!existsSync(file)) return null;
  try {
    const parsed = ReplicaStatusSchema.safeParse(JSON.parse(readFileSync(file, "utf8")));
    return parsed.success ? parsed.data : null;
  } catch {
    // An unreadable status file means "never replicated": doctor reports it and the next replication rewrites it.
    return null;
  }
}

/** The replica folder: BOROS_REPLICA_DIR when set (tests, unusual setups), else the setting, with `~` expanded. */
export function replicaDir(setting: string, env: NodeJS.ProcessEnv = process.env): string {
  return expandHome(env.BOROS_REPLICA_DIR ?? setting);
}

/** The snapshots in the folder, newest first. */
export function listSnapshots(dir: string): Array<{ day: string; file: string }> {
  const folder = join(dir, SNAPSHOTS_DIR);
  if (!existsSync(folder)) return [];
  return readdirSync(folder)
    .map((name) => ({ name, m: name.match(SNAPSHOT_NAME) }))
    .filter((x): x is { name: string; m: RegExpMatchArray } => x.m !== null)
    .map((x) => ({ day: x.m[1] as string, file: join(folder, x.name) }))
    .sort((a, b) => b.day.localeCompare(a.day));
}

/** Whether a file is a SQLite database that passes a quick integrity check. */
function healthy(file: string): boolean {
  if (!existsSync(file)) return false;
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    const row = db.prepare("PRAGMA quick_check").get() as { quick_check?: string } | undefined;
    return row?.quick_check === "ok";
  } catch {
    // Not a database, or a corrupt one: the caller falls back to the next copy.
    return false;
  } finally {
    db?.close();
  }
}

export type RestoreResult =
  | { restored: false }
  | { restored: true; from: string; kind: "replica" | "snapshot" };

/**
 * At boot, before the database is opened: when state.db is missing, put back the replica (or, if it is unusable, the
 * newest healthy snapshot). Leftover WAL files of the lost database are moved aside, never deleted, so that SQLite
 * cannot apply them to the restored copy. Does nothing when state.db exists or there is nothing to restore.
 */
export function restoreState(
  dbFile: string,
  dir: string,
  log?: ReplicaLog,
  now: Date = new Date(),
): RestoreResult {
  if (existsSync(dbFile)) return { restored: false };
  const candidates: Array<{ file: string; kind: "replica" | "snapshot" }> = [
    { file: join(dir, REPLICA_FILE), kind: "replica" },
    ...listSnapshots(dir).map((s) => ({ file: s.file, kind: "snapshot" as const })),
  ];
  const source = candidates.find((c) => healthy(c.file));
  if (!source) {
    if (existsSync(join(dir, REPLICA_FILE)))
      log?.error(
        `state.db is missing and the replica in ${dir} is unusable: starting with an empty database`,
      );
    return { restored: false };
  }
  mkdirSync(dirname(dbFile), { recursive: true });
  const stamp = now.toISOString().replace(/[:.]/g, "-");
  for (const suffix of ["-wal", "-shm", "-journal"]) {
    const leftover = `${dbFile}${suffix}`;
    if (existsSync(leftover)) renameSync(leftover, `${dbFile}${suffix}.orphan-${stamp}`);
  }
  const tmp = `${dbFile}.restoring`;
  copyFileSync(source.file, tmp);
  renameSync(tmp, dbFile);
  log?.info(`state.db was missing: restored it from the ${source.kind} ${source.file}`);
  return { restored: true, from: source.file, kind: source.kind };
}

export interface ReplicatorOptions {
  /** The replica folder (another disk). */
  dir: string;
  /** Seconds between two checks for changes. */
  intervalSeconds: number;
  /** Days a daily snapshot is kept. */
  snapshotDays: number;
  log?: ReplicaLog;
  now?: () => Date;
}

/** Copies the heart's database to the replica folder after it changes, and takes the daily snapshot. */
export class Replicator {
  private timer: ReturnType<typeof setInterval> | null = null;
  private running: Promise<boolean> | null = null;
  private seen: string | null = null;
  private failing = false;

  constructor(
    private readonly db: Db,
    private readonly dbFile: string,
    private readonly opts: ReplicatorOptions,
  ) {}

  private now(): Date {
    return this.opts.now?.() ?? new Date();
  }

  /** A marker that changes with every commit, by this connection (total_changes) or another (data_version). */
  private marker(): string {
    const v = this.db.get<{ data_version: number }>("PRAGMA data_version")?.data_version ?? 0;
    const c = this.db.get<{ c: number }>("SELECT total_changes() AS c")?.c ?? 0;
    return `${v}:${c}`;
  }

  /**
   * Refreshes the replica when the database changed since the last replication (always with `force`). The copy is
   * written next to the replica and renamed over it, so the replica is always a whole, consistent database.
   */
  replicate(force = false): Promise<boolean> {
    if (this.running) return this.running.then(() => this.replicate(force));
    const marker = this.marker();
    if (!force && marker === this.seen) return Promise.resolve(false);
    this.running = this.copy(marker).finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async copy(marker: string): Promise<boolean> {
    const at = this.now();
    const target = join(this.opts.dir, REPLICA_FILE);
    const tmp = `${target}.partial`;
    try {
      mkdirSync(this.opts.dir, { recursive: true });
      rmSync(tmp, { force: true });
      await backup(this.db.raw, tmp);
      renameSync(tmp, target);
      writeAtomic(
        join(this.opts.dir, STATUS_FILE),
        `${JSON.stringify({ replicatedAt: at.toISOString(), source: this.dbFile } satisfies ReplicaStatus)}\n`,
      );
      this.seen = marker;
      if (this.failing) this.opts.log?.info(`state replica in ${this.opts.dir} is up to date again`);
      this.failing = false;
      return true;
    } catch (e) {
      rmSync(tmp, { force: true });
      // Logged once per outage, then retried every interval; doctor shows the growing lag.
      if (!this.failing)
        this.opts.log?.error(`could not replicate state.db to ${this.opts.dir}: ${errText(e)}`);
      this.failing = true;
      return false;
    }
  }

  /**
   * Takes today's snapshot with VACUUM INTO when it is missing, then deletes snapshots older than the retention.
   * Returns the new snapshot's path, or null when today's already existed or it failed.
   */
  snapshot(): string | null {
    const today = this.now();
    const folder = join(this.opts.dir, SNAPSHOTS_DIR);
    const file = join(folder, `state-${day(today)}.db`);
    let made: string | null = null;
    try {
      if (!existsSync(file)) {
        mkdirSync(folder, { recursive: true });
        const tmp = join(folder, `.${basename(file)}.partial`);
        rmSync(tmp, { force: true });
        this.db.run("VACUUM INTO ?", tmp);
        renameSync(tmp, file);
        made = file;
      }
      const oldest = day(new Date(today.getTime() - (this.opts.snapshotDays - 1) * DAY_MS));
      for (const s of listSnapshots(this.opts.dir)) if (s.day < oldest) rmSync(s.file, { force: true });
    } catch (e) {
      this.opts.log?.error(`could not take the daily snapshot of state.db in ${folder}: ${errText(e)}`);
    }
    return made;
  }

  /** Replicates at once, then every interval; takes the daily snapshot at boot and whenever the day changes. */
  start(): void {
    if (this.timer) return;
    this.snapshot();
    void this.replicate(true);
    let lastDay = day(this.now());
    this.timer = setInterval(() => {
      const today = day(this.now());
      if (today !== lastDay) {
        lastDay = today;
        this.snapshot();
      }
      void this.replicate();
    }, this.opts.intervalSeconds * 1000);
    this.timer.unref?.();
  }

  /**
   * At shutdown, before the database closes: folds the WAL into state.db (so closing writes nothing more) and
   * replicates the final state, leaving the replica with no lag.
   */
  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    try {
      this.db.raw.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    } catch (e) {
      this.opts.log?.error(`could not checkpoint state.db before its last replication: ${errText(e)}`);
    }
    await this.replicate(true);
  }
}

/** When the state database last changed: the newest of its file and its WAL. */
function lastWrite(dbFile: string): number | null {
  const times = [dbFile, `${dbFile}-wal`].filter((f) => existsSync(f)).map((f) => statSync(f).mtimeMs);
  return times.length > 0 ? Math.max(...times) : null;
}

export type ReplicaCheck = { status: "ok" | "warn" | "fail"; text: string };

function seconds(ms: number): string {
  const s = Math.round(ms / 1000);
  return s < 120 ? `${s} s` : s < 7200 ? `${Math.round(s / 60)} min` : `${Math.round(s / 3600)} h`;
}

export interface ReplicaCheckOptions {
  /** How often the heart replicates: a lag under a few intervals is normal. */
  intervalSeconds: number;
  snapshotDays: number;
  now?: Date;
}

/**
 * Doctor's checks of the replica: its lag (how much newer the database is than its last copy), that it lives on
 * another disk than the state, and the daily snapshots.
 */
export function replicaChecks(dbFile: string, dir: string, opts: ReplicaCheckOptions): ReplicaCheck[] {
  const now = opts.now ?? new Date();
  const status = readStatus(dir);
  const checks: ReplicaCheck[] = [];
  if (!status || !existsSync(join(dir, REPLICA_FILE))) {
    checks.push({
      status: "warn",
      text: `no state replica in ${dir} yet: the running heart writes it a few seconds after it starts`,
    });
  } else {
    const at = Date.parse(status.replicatedAt);
    const written = lastWrite(dbFile);
    const lag = written === null ? 0 : Math.max(0, written - at);
    const tolerance = Math.max(3 * opts.intervalSeconds * 1000, 60_000);
    const text = `state replica in ${dir}: lag ${seconds(lag)} (last replicated ${seconds(now.getTime() - at)} ago)`;
    checks.push(
      lag <= tolerance
        ? { status: "ok", text }
        : { status: "warn", text: `${text}: is the heart running and the replica's disk writable?` },
    );
  }
  const stateDir = dirname(dbFile);
  if (existsSync(dir) && existsSync(stateDir) && statSync(dir).dev === statSync(stateDir).dev)
    checks.push({
      status: "warn",
      text: `the state replica is on the same disk as the state folder: set state.replicaDir to another disk`,
    });
  const snapshots = listSnapshots(dir);
  const newest = snapshots[0];
  if (!newest) checks.push({ status: "warn", text: "no daily snapshot of state.db yet" });
  else {
    const fresh = newest.day >= day(new Date(now.getTime() - DAY_MS));
    checks.push({
      status: fresh ? "ok" : "warn",
      text: `${snapshots.length} daily snapshot(s), newest ${newest.day} (kept ${opts.snapshotDays} days)`,
    });
  }
  return checks;
}
