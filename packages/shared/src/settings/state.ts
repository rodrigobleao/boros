import { z } from "zod";

/** `state`: the state database's continuous replica on another disk and its daily snapshots (ADR 0047). */
export const stateSection = z.object({
  /** Folder of the replica and its snapshots: on another disk than the state folder (`~` is the home folder). */
  replicaDir: z.string().trim().min(1),
  /** Seconds between two replications of a changed database: the most a restore can lose. */
  replicaSeconds: z.number().positive(),
  /** Days a daily VACUUM INTO snapshot is kept. */
  snapshotDays: z.number().int().min(1),
});
