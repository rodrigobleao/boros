import { chmodSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { inspectJob, nodeJob, reapJob, startJob } from "@boros/jobs";
import { afterEach, describe, expect, it } from "vitest";
import { EVIDENCE_FOLDER, RUNS_FOLDER } from "../../constants.ts";
import { stopAll } from "../stop.ts";

const LASTING_JOB = fileURLToPath(new URL("../../testing/lasting-job.ts", import.meta.url));

const made: string[] = [];

function dataFolder(): string {
  const folder = mkdtempSync(join(tmpdir(), "boros-stop-"));
  made.push(folder);
  return folder;
}

afterEach(() => {
  for (const folder of made.splice(0)) {
    for (const inside of [RUNS_FOLDER, EVIDENCE_FOLDER]) {
      try {
        chmodSync(join(folder, inside), 0o755);
      } catch {
        // The test did not make this folder.
      }
    }
    rmSync(folder, { recursive: true, force: true });
  }
});

describe("stopAll", () => {
  it("ends nothing in a data folder with no runs and no evidence", async () => {
    expect(await stopAll(dataFolder())).toEqual({ worker: false, jobs: 0 });
  });

  it("ends nothing in empty runs and evidence folders", async () => {
    const folder = dataFolder();
    mkdirSync(join(folder, RUNS_FOLDER));
    mkdirSync(join(folder, EVIDENCE_FOLDER));
    expect(await stopAll(folder)).toEqual({ worker: false, jobs: 0 });
  });

  it("ends every run and every gate under way, and counts them", async () => {
    const folder = dataFolder();
    const jobs = [
      join(folder, RUNS_FOLDER, "stream-1", "run-1"),
      join(folder, EVIDENCE_FOLDER, "stream-1", "round-1", "1-lint"),
      join(folder, EVIDENCE_FOLDER, "stream-1", "round-1", "2-tests"),
    ];
    try {
      await Promise.all(jobs.map((job) => startJob(job, nodeJob(LASTING_JOB, [job]))));

      expect(await stopAll(folder)).toEqual({ worker: false, jobs: 3 });
      expect(await Promise.all(jobs.map(inspectJob))).toEqual(jobs.map(() => ({ state: "lost" })));
    } finally {
      await Promise.all(jobs.map(reapJob));
    }
  });

  it("fails when the runs folder cannot be listed", async () => {
    const folder = dataFolder();
    mkdirSync(join(folder, RUNS_FOLDER));
    chmodSync(join(folder, RUNS_FOLDER), 0o000);
    await expect(stopAll(folder)).rejects.toMatchObject({ code: "EACCES" });
  });

  it("fails when the evidence folder cannot be listed", async () => {
    const folder = dataFolder();
    mkdirSync(join(folder, EVIDENCE_FOLDER));
    chmodSync(join(folder, EVIDENCE_FOLDER), 0o000);
    await expect(stopAll(folder)).rejects.toMatchObject({ code: "EACCES" });
  });
});
