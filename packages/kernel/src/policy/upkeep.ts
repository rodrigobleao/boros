import { z } from "zod";

/**
 * What the owner may tune of how boros keeps its data folder: the folders of workspaces, the free
 * space of its disk, and the backups.
 */

export { DiskSchema } from "./disk.ts";

const MIN_SHELVE_DAYS = 0;

/**
 * A stream that someone means to take up again is taken up within days. After three it is waiting for
 * a decision, and the packages installed in its folder, most of a gigabyte, are made again by the setup.
 */
const DEFAULT_SHELVE_DAYS = 3;

/** A year. A folder kept longer than this is kept for ever, which zero already says. */
const MAX_SHELVE_DAYS = 365;

/** No automatic backup at all: the owner backs up by hand, or not. */
const MIN_BACKUPS_KEPT = 0;

/** A backup a day for a week: a mistake found days later can still be gone back over. */
const DEFAULT_BACKUPS_KEPT = 7;

/** A year of days. Past this the backups fill the disk of the machine they are meant to protect. */
const MAX_BACKUPS_KEPT = 366;

export const WorkspacesSchema = z
  .strictObject({
    /**
     * After how many days a parked stream gives the folder of its workspace back. What the folder held
     * is kept in the repository, and comes back when the stream is taken up again. Zero never does it.
     */
    shelveAfterDays: z.number().int().min(MIN_SHELVE_DAYS).max(MAX_SHELVE_DAYS).default(DEFAULT_SHELVE_DAYS),
  })
  .readonly();

export const BackupSchema = z
  .strictObject({
    /**
     * How many of the newest backups that boros takes of its database by itself, once a day while
     * it serves, are kept. Zero takes none.
     */
    keepCount: z.number().int().min(MIN_BACKUPS_KEPT).max(MAX_BACKUPS_KEPT).default(DEFAULT_BACKUPS_KEPT),
  })
  .readonly();
