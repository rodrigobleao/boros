import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { type Application, saidBy, subjectThatMayWorkAgain } from "@boros/application";
import {
  failedWith,
  type Instant,
  isAbsence,
  MINUTES_PER_HOUR,
  MS_PER_DAY,
  MS_PER_MINUTE,
} from "@boros/kernel";
import { BACKUPS_FOLDER, DATABASE_FILE } from "../constants.ts";
import { atAPace, type Paced } from "../shared/readings.ts";
import { backup, MANIFEST_FILE, ManifestSchema } from "./backup.ts";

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

const NOT_A_FOLDER_CODE = "ENOTDIR";
const LINK_IN_A_CIRCLE_CODE = "ELOOP";

/** A backup that boros took by itself: its folder, and when it was taken. */
export type Taken = { readonly folder: string; readonly madeAtMs: number };

type UnreadableBackup = { readonly kind: "unreadable"; readonly folder: string; readonly said: string };

type BackupFolder =
  ({ readonly kind: "backup" } & Taken) | { readonly kind: "not-a-backup" } | UnreadableBackup;

function parseBackupList(folder: string, list: string): BackupFolder {
  try {
    const madeAtMs = Date.parse(ManifestSchema.parse(JSON.parse(list)).madeAt);
    return Number.isNaN(madeAtMs) ? { kind: "not-a-backup" } : { kind: "backup", folder, madeAtMs };
  } catch {
    return { kind: "not-a-backup" };
  }
}

function isNoListThere(failure: unknown): boolean {
  return (
    isAbsence(failure) || failedWith(failure, NOT_A_FOLDER_CODE) || failedWith(failure, LINK_IN_A_CIRCLE_CODE)
  );
}

function lookAtBackupFolder(folder: string): BackupFolder {
  let list: string;
  try {
    list = readFileSync(join(folder, MANIFEST_FILE)).toString();
  } catch (failure) {
    if (isNoListThere(failure)) return { kind: "not-a-backup" };
    return { kind: "unreadable", folder, said: saidBy(failure) };
  }
  return parseBackupList(folder, list);
}

function unreadableBackupsIn(folder: BackupFolder): UnreadableBackup[] {
  switch (folder.kind) {
    case "backup":
    case "not-a-backup":
      return [];
    case "unreadable":
      return [folder];
  }
}

type LookAtBackups = { readonly taken: Taken[]; readonly unreadable: UnreadableBackup[] };

function lookAtEveryBackupFolder(dataDir: string): LookAtBackups {
  const backups = join(dataDir, BACKUPS_FOLDER);
  if (!existsSync(backups)) return { taken: [], unreadable: [] };
  const folders = readdirSync(backups).map((name) => lookAtBackupFolder(join(backups, name)));
  return {
    taken: folders
      .filter((folder) => folder.kind === "backup")
      .sort((one, other) => one.madeAtMs - other.madeAtMs),
    unreadable: folders.flatMap(unreadableBackupsIn),
  };
}

/**
 * The backups of the folder of backups of a data folder, the oldest first. A folder there whose list
 * cannot be read is not one of them: it is not counted, and it is never deleted.
 */
export function backupsOf(dataDir: string): Taken[] {
  return lookAtEveryBackupFolder(dataDir).taken;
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
  private standingFailure: { readonly atMs: number; readonly said: string } | undefined;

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
  private lookAtBackupsUntil(now: number): LookAtBackups {
    const { taken, unreadable } = lookAtEveryBackupFolder(this.dataDir);
    return { taken: taken.filter(({ madeAtMs }) => madeAtMs <= now), unreadable };
  }

  private tellWhatIsWrong(unreadable: readonly UnreadableBackup[]): void {
    const wrong = unreadable.map(
      ({ folder, said }) =>
        `The list of the backup in ${folder} cannot be read, so that backup is neither counted nor deleted. ${said}`,
    );
    if (this.standingFailure !== undefined) {
      wrong.push(`No backup of the database was taken. ${this.standingFailure.said}`);
    }
    this.app.troubles.tell(subjectThatMayWorkAgain(THE_BACKUP), wrong);
  }

  /** Takes a backup when one is due, and then deletes the oldest backups past the ones kept. Answers no stream opened. */
  async backUp(): Promise<number> {
    const now = this.app.clock.now();
    // A data folder with no database has no work to lose yet. One that serves opened its database.
    if (!existsSync(join(this.dataDir, DATABASE_FILE))) return 0;
    // A failure later than now is as a backup later than now: it says nothing of when the next is due.
    const failedAtMs = this.standingFailure?.atMs ?? NEVER;
    const failed = failedAtMs > now ? NEVER : failedAtMs;
    const before = this.lookAtBackupsUntil(now);
    const last = Math.max(before.taken.at(-1)?.madeAtMs ?? NEVER, failed);
    if (now - last < BACKUP_EVERY_MS) {
      this.tellWhatIsWrong(before.unreadable);
      return 0;
    }
    const to = join(this.dataDir, BACKUPS_FOLDER, folderNameAt(now));
    const there = existsSync(to);
    try {
      await backup(this.dataDir, [], to, now);
    } catch (failure) {
      // A backup half written is none, and would be taken for the newest. What was there before is
      // not this one's, and a backup that failed before it made its folder left none.
      if (!there) rmSync(to, { recursive: true, force: true });
      this.standingFailure = { atMs: now, said: saidBy(failure) };
      this.tellWhatIsWrong(before.unreadable);
      return 0;
    }
    this.standingFailure = undefined;
    const { taken, unreadable } = this.lookAtBackupsUntil(now);
    for (const old of taken.slice(0, Math.max(0, taken.length - this.keepCount))) {
      rmSync(old.folder, { recursive: true });
    }
    this.tellWhatIsWrong(unreadable);
    return 0;
  }

  /** Looks whether a backup is due now, and again each time so long has passed since the last look ended. */
  every(everyMs: number): Paced {
    return atAPace(this.app.troubles, THE_LOOKS, () => this.backUp(), { everyMs });
  }
}
