import { type CommitId, type Instant, MINUTES_PER_HOUR, MS_PER_MINUTE } from "@boros/kernel";

export const BACKUP_LOOK_EVERY_MS = MINUTES_PER_HOUR * MS_PER_MINUTE;

export type LastGoodPass =
  { readonly kind: "ended"; readonly endedWellAt: Instant } | { readonly kind: "none" };

export type StandingOfRunningVersion =
  | { readonly kind: "nothingAgainstIt" }
  | { readonly kind: "onTrial" }
  | { readonly kind: "unprovenAndStays"; readonly since: Instant };

export interface VitalSigns {
  isBorosAtWork(): Promise<boolean>;
  whenLastPassEndedWell(): Promise<LastGoodPass>;
  whenNewestBackupWasTaken(now: Instant): Promise<Instant | undefined>;
  findStandingOfRunningVersion(running: CommitId): Promise<StandingOfRunningVersion>;
}
