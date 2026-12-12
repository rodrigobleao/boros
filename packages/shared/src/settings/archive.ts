import { z } from "zod";

/**
 * `archive`: the analysis archive (HEART-162). What the retention removes from the live tables and folders
 * (transcripts and messages of old sessions, old system events) is first appended to a monthly file under
 * `~/.boros/archive`, which nothing deletes. Off, the retention deletes them as before.
 */
export const archiveSection = z.object({ enabled: z.boolean().default(true) }).default({ enabled: true });
