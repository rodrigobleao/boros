import { z } from "zod";

/*
 * What the policy says about what boros keeps on the disk, and for how long: the folder of the
 * workspace of a parked stream, and the folders that the runs and the gates of a stream that ended left.
 */

const MIN_SHELVE_DAYS = 0;

/**
 * A stream that someone means to take up again is taken up within days. After three it is waiting for
 * a decision, and the packages installed in its folder, most of a gigabyte, are made again by the setup.
 */
const DEFAULT_SHELVE_DAYS = 3;

/** A year. A folder kept longer than this is kept for ever, which zero already says. */
const MAX_SHELVE_DAYS = 365;

const MIN_EVIDENCE_DAYS = 0;

/**
 * A month. A change that is questioned is questioned within weeks of entering the trunk, and its
 * history stays in the log after the folders of its runs and gates, which only grow, are gone.
 */
const DEFAULT_EVIDENCE_DAYS = 30;

/** A year. Evidence kept longer than this is kept for ever, which zero already says. */
const MAX_EVIDENCE_DAYS = 365;

export const WorkspacesSchema = z
  .strictObject({
    /**
     * After how many days a parked stream gives the folder of its workspace back. What the folder held
     * is kept in the repository, and comes back when the stream is taken up again. Zero never does it.
     */
    shelveAfterDays: z.number().int().min(MIN_SHELVE_DAYS).max(MAX_SHELVE_DAYS).default(DEFAULT_SHELVE_DAYS),
  })
  .readonly();

export const EvidenceSchema = z
  .strictObject({
    /**
     * After how many days a stream that ended, in the trunk or cancelled, loses the folders that its
     * runs and gates left in the data folder. The log keeps its history. Zero keeps them for ever.
     */
    removeAfterDays: z
      .number()
      .int()
      .min(MIN_EVIDENCE_DAYS)
      .max(MAX_EVIDENCE_DAYS)
      .default(DEFAULT_EVIDENCE_DAYS),
  })
  .readonly();
