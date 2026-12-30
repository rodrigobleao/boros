import { z } from "zod";
import { HOURS_PER_DAY } from "../shared/units.ts";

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

const DEFAULT_BACKUPS_KEPT = 7;

const MAX_BACKUPS_KEPT = 366;

// why: boros looks for a due backup once an hour; held by "are not further apart than the shortest interval that the policy allows"
const MIN_HOURS_BETWEEN_BACKUPS = 1;

const DEFAULT_HOURS_BETWEEN_BACKUPS = HOURS_PER_DAY;

const DAYS_PER_YEAR = 365;

const MAX_HOURS_BETWEEN_BACKUPS = DAYS_PER_YEAR * HOURS_PER_DAY;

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
    keepCount: z.number().int().min(MIN_BACKUPS_KEPT).max(MAX_BACKUPS_KEPT).default(DEFAULT_BACKUPS_KEPT),
    everyHours: z
      .number()
      .int()
      .min(MIN_HOURS_BETWEEN_BACKUPS)
      .max(MAX_HOURS_BETWEEN_BACKUPS)
      .default(DEFAULT_HOURS_BETWEEN_BACKUPS),
  })
  .readonly();
