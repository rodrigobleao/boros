import { FakeVitalSigns } from "./vital-signs.ts";
import { describeVitalSigns } from "./vital-signs-contract.ts";

describeVitalSigns("the fake vital signs", () => {
  const signs = new FakeVitalSigns();
  return {
    signs,
    startBoros: () => {
      signs.atWork = true;
    },
    killBoros: () => {
      signs.atWork = false;
    },
    endPassWell: (endedAt) => {
      signs.lastPassEndedWellAt = endedAt;
    },
    takeBackup: (takenAt) => signs.backupsTakenAt.push(takenAt),
    putOnTrial: (commit) => signs.standings.set(commit, { kind: "onTrial" }),
    keepAsUnproven: (commit, since) => signs.standings.set(commit, { kind: "unprovenAndStays", since }),
    breakEveryReading: () => {
      signs.failing.isBorosAtWork = "The lock cannot be read.";
      signs.failing.whenLastPassEndedWell = "The last pass cannot be read.";
      signs.failing.whenNewestBackupWasTaken = "The backups cannot be read.";
      signs.failing.findStandingOfRunningVersion = "The trial cannot be read.";
    },
    holds: () => JSON.stringify({ ...signs, standings: [...signs.standings] }),
  };
});
