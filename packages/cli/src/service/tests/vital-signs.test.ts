import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describeVitalSigns, handClock, RecordedTroubles } from "@boros/application/testing";
import { SqliteStore } from "@boros/store-sqlite";
import { afterAll, vi } from "vitest";
import { backup } from "../../backups/backup.ts";
import { readEverythingIn } from "../../testing/everything-in.ts";
import { keepUnprovenVersion } from "../../updates/unproven-version.ts";
import { closeTrialOfUpdate, openTrialOfUpdate } from "../../updates/update-trial.ts";
import { keepWhenLastPassEndedWell } from "../last-good-pass.ts";
import { vitalSignsIn } from "../vital-signs.ts";

const { startsOfLivingProcesses } = vi.hoisted(() => ({
  startsOfLivingProcesses: new Map<number, string>(),
}));
vi.mock("@boros/jobs", async (actual) => ({
  ...(await actual<object>()),
  startOf: (pid: number) => Promise.resolve(startsOfLivingProcesses.get(pid)),
}));

const HOLDER = { pid: 4_000_001, startedAt: "earlier" };
const FILES_THAT_ARE_READ = ["run.lock", "last-good-pass.json", "update-trial.json"];

const root = mkdtempSync(join(tmpdir(), "boros-vital-signs-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

describeVitalSigns("the data folder of a boros", () => {
  const dataDir = mkdtempSync(join(root, "data-"));
  startsOfLivingProcesses.clear();
  const nothing = () => {};
  return {
    signs: vitalSignsIn(dataDir),
    startBoros: () => {
      writeFileSync(join(dataDir, "run.lock"), JSON.stringify(HOLDER));
      startsOfLivingProcesses.set(HOLDER.pid, HOLDER.startedAt);
    },
    killBoros: () => startsOfLivingProcesses.delete(HOLDER.pid),
    endPassWell: (endedAt) => {
      const app = { clock: handClock(endedAt), troubles: new RecordedTroubles() };
      keepWhenLastPassEndedWell({ began: nothing, ended: nothing, idle: nothing }, app, dataDir).ended(
        "well",
      );
    },
    takeBackup: (takenAt) => {
      new SqliteStore(join(dataDir, "boros.db")).close();
      return backup(dataDir, [], join(dataDir, "backups", `taken-at-${takenAt}`), takenAt);
    },
    putOnTrial: (commit) => {
      const limits = { proveWithinMinutes: 3, maxEndsBeforeProof: 0 };
      openTrialOfUpdate(dataDir, { folder: "/boros", left: commit, taken: commit, limits, tablesOfLeft: 14 });
    },
    keepAsUnproven: (commit, since) => {
      const why = "No pass of its work ended well.";
      keepUnprovenVersion(dataDir, { commit, why, whyNotPutBack: "It is missing.", since });
      closeTrialOfUpdate(dataDir);
    },
    breakEveryReading: () => {
      for (const name of FILES_THAT_ARE_READ) mkdirSync(join(dataDir, name));
      writeFileSync(join(dataDir, "backups"), "a file where the folder of backups should be\n");
    },
    holds: () => readEverythingIn(dataDir),
  };
});
