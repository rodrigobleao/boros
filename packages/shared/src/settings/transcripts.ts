import { z } from "zod";

/** `transcripts`: how long sessions' transcripts are kept and whether secrets are masked in them. */
export const transcriptsSection = z.object({
  retentionDays: z.number().int().min(1),
  maskSecrets: z.boolean(),
});
