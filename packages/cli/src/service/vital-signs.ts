import type { VitalSigns } from "@boros/application";
import { InstantSchema } from "@boros/kernel";
import { backupsOf } from "../backups/daily-backups.ts";
import { workingIn } from "../installation/instance-lock.ts";
import { findStandingOfVersion } from "../updates/standing-of-version.ts";
import { readWhenLastPassEndedWell } from "./last-good-pass.ts";

export function vitalSignsIn(dataDir: string): VitalSigns {
  return {
    isBorosAtWork: async () => (await workingIn(dataDir)) !== undefined,
    whenLastPassEndedWell: async () => {
      const read = readWhenLastPassEndedWell(dataDir);
      if (read.kind === "unreadable") throw new Error(read.why);
      return read;
    },
    whenNewestBackupWasTaken: async (now) => {
      const newest = backupsOf(dataDir).findLast(({ madeAtMs }) => madeAtMs <= now);
      return newest && InstantSchema.parse(newest.madeAtMs);
    },
    findStandingOfRunningVersion: async (running) => {
      const standing = findStandingOfVersion(running, dataDir);
      switch (standing.kind) {
        case "nothingAgainstIt":
        case "onTrial":
          return { kind: standing.kind };
        case "unprovenAndStays":
          return { kind: "unprovenAndStays", since: standing.unproven.since };
        case "cannotBeTold":
          throw new Error(standing.why);
      }
    },
  };
}
