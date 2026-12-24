import { existsSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { type Application, saidBy } from "@boros/application";
import { type Instant, MINUTES_PER_HOUR, MS_PER_DAY, MS_PER_MINUTE } from "@boros/kernel";
import { backup, manifestIn } from "./backup.ts";
import { BACKUPS_FOLDER, DATABASE_FILE } from "./constants.ts";
import { atAPace, type Paced } from "./readings.ts";

/**
 * How often a boros that serves looks whether a backup is due. Much shorter than a day, so that one
 * that was started again takes its backup within an hour of it being due, and never twice in a day.
 */
export const BACKUP_LOOK_EVERY_MS = MINUTES_PER_HOUR * MS_PER_MINUTE;

/** How long after a backup, or after one that failed, the next one is taken. Not a policy value: a day. */
const BACKUP_EVERY_MS = MS_PER_DAY;

/** Before anything: no backup was taken, and none failed. */
const NEVER = Number.NEGATIVE_INFINITY;

/** What the trouble of a backup that failed is about. */
const THE_BACKUP = "the backup of the database";

/** What the trouble of a look that failed outright is about, before any backup was tried. */
const THE_LOOKS = "the looks for a backup of the database that is due";

/** A backup that boros took by itself: its folder, and when it was taken. */
export type Taken = { readonly folder: string; readonly madeAtMs: number };

/** When the backup in a folder was taken, as its list says, or nothing when the list cannot be read. */
function madeAtOf(folder: string): number | undefined {
  try {
    const madeAtMs = Date.parse(manifestIn(folder).madeAt);
    return Number.isNaN(madeAtMs) ? undefined : madeAtMs;
  } catch {
    return undefined;
  }
}

/**
 * The backups of the folder of backups of a data folder, the oldest first. A folder there whose list
 * cannot be read is not one of them: it is not counted, and it is never deleted.
 */
export function backupsOf(dataDir: string): Taken[] {
  const backups = join(dataDir, BACKUPS_FOLDER);
  if (!existsSync(backups)) return [];
  const taken: Taken[] = [];
  // A file there is no folder of a backup, and has no list to read either.
  for (const name of readdirSync(backups)) {
    const folder = join(backups, name);
    const madeAtMs = madeAtOf(folder);
    if (madeAtMs !== undefined) taken.push({ folder, madeAtMs });
  }
  return taken.sort((one, other) => one.madeAtMs - other.madeAtMs);
}

/** The name of the folder of a backup taken at an instant. The names sort as the instants do. */
function folderNameAt(backupInstant: Instant): string {
  return new Date(backupInstant).toISOString().replaceAll(":", "");
}

/**
 * The backups of the database that a boros takes by itself while it serves: once a day, into the
 * folder of backups of its data folder, keeping the newest `keepCount`. The repositories are not
 * in them: the remote of a project holds them, and `boros backup` bundles them. A backup that fails
 * is told as a trouble and tried again a day later.
 */
export class DailyBackups {
  private readonly app: Application;
  private readonly dataDir: string;
  private readonly keepCount: number;
  /**
   * When the last backup failed, or never. A backup taken since is newer, and counts instead. A boros
   * that is started again tries at once.
   */
  private failedAtMs = NEVER;

  constructor(app: Application, dataDir: string, keepCount: number) {
    this.app = app;
    this.dataDir = dataDir;
    this.keepCount = keepCount;
  }

  /**
   * The backups taken so far, the oldest first: the ones that count, for when the next is due and for
   * how many are kept. One that says it was taken later than now was dated by a clock that was ahead,
   * or that was set back since. It is neither counted nor deleted until the clock reaches its time:
   * counted, it would keep the next from being taken, and take the place of one taken since.
   */
  private sofar(now: number): Taken[] {
    return backupsOf(this.dataDir).filter(({ madeAtMs }) => madeAtMs <= now);
  }

  /** Takes a backup when one is due, and then deletes the oldest backups past the ones kept. Answers no stream opened. */
  async backUp(): Promise<number> {
    const now = this.app.clock.now();
    // A data folder with no database has no work to lose yet. One that serves opened its database.
    if (!existsSync(join(this.dataDir, DATABASE_FILE))) return 0;
    // A failure later than now is as a backup later than now: it says nothing of when the next is due.
    const failed = this.failedAtMs > now ? NEVER : this.failedAtMs;
    const last = Math.max(this.sofar(now).at(-1)?.madeAtMs ?? NEVER, failed);
    if (now - last < BACKUP_EVERY_MS) return 0;
    const to = join(this.dataDir, BACKUPS_FOLDER, folderNameAt(now));
    const there = existsSync(to);
    try {
      await backup(this.dataDir, [], to, now);
    } catch (failure) {
      // A backup half written is none, and would be taken for the newest. What was there before is
      // not this one's, and a backup that failed before it made its folder left none.
      if (!there) rmSync(to, { recursive: true, force: true });
      this.failedAtMs = now;
      this.app.troubles.tell(THE_BACKUP, [`No backup of the database was taken. ${saidBy(failure)}`]);
      return 0;
    }
    const kept = this.sofar(now);
    for (const old of kept.slice(0, Math.max(0, kept.length - this.keepCount))) {
      rmSync(old.folder, { recursive: true });
    }
    this.app.troubles.tell(THE_BACKUP, []);
    return 0;
  }

  /** Looks whether a backup is due now, and again each time so long has passed since the last look ended. */
  every(everyMs: number): Paced {
    return atAPace(this.app.troubles, THE_LOOKS, () => this.backUp(), { everyMs });
  }
}
