import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { RecordedTroubles } from "@boros/application/testing";
import { inspectJob, nodeJob, reapJob, startJob, temporaryFolderOfJob } from "@boros/jobs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EVIDENCE_FOLDER, RUNS_FOLDER } from "../../constants.ts";
import {
  listTemporaryFoldersOfJobs,
  useTemporaryFolderInside,
} from "../../testing/temporary-folders-of-runs.ts";
import { stopAll } from "../stop.ts";

const LASTING_JOB = fileURLToPath(new URL("../../testing/lasting-job.ts", import.meta.url));

let folder = "";
let temporary = "";
let jobs: string[] = [];
beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(), "boros-stop-temporary-"));
  temporary = useTemporaryFolderInside(folder);
  jobs = [
    join(folder, RUNS_FOLDER, "stream-1", "run-1"),
    join(folder, RUNS_FOLDER, "stream-1", "run-2"),
    join(folder, EVIDENCE_FOLDER, "stream-1", "round-1", "1-lint"),
  ];
  await Promise.all(jobs.map((job) => startJob(job, nodeJob(LASTING_JOB, [job]))));
});
afterEach(async () => {
  await Promise.all(jobs.map(reapJob));
  vi.unstubAllEnvs();
  rmSync(folder, { recursive: true, force: true });
});

const temporaryFoldersOfRuns = () => jobs.slice(0, 2).map(temporaryFolderOfJob);

const statesOfJobs = async () => (await Promise.all(jobs.map(inspectJob))).map(({ state }) => state);

describe("the temporary folders of the runs that a stop ended", () => {
  it.each([
    ["whole", () => folder],
    ["relative", () => relative(process.cwd(), folder)],
  ])(
    "are gone when the data folder is given by a %s path, and what is of no run stays",
    async (_how, dataDir) => {
      for (const own of temporaryFoldersOfRuns()) {
        mkdirSync(own);
        writeFileSync(join(own, "draft"), "");
      }
      mkdirSync(join(temporary, "boros-0123456789abcdef"));
      const troubles = new RecordedTroubles();

      expect(await stopAll(dataDir(), troubles)).toEqual({ worker: false, jobs: 3 });

      expect(listTemporaryFoldersOfJobs(temporary)).toEqual(["boros-0123456789abcdef"]);
      expect(await statesOfJobs()).toEqual(["lost", "lost", "lost"]);
      expect(troubles.told).toEqual([]);
    },
  );

  it("are gone but for one with a link in its place, which is told with its run, and every job is ended", async () => {
    const [link = "", other = ""] = temporaryFoldersOfRuns();
    symlinkSync(folder, link);
    mkdirSync(other);
    const troubles = new RecordedTroubles();

    expect(await stopAll(folder, troubles)).toEqual({ worker: false, jobs: 3 });

    expect(troubles.told).toEqual([
      {
        about: "the temporary folder of the run run-1 of the stream stream-1",
        wrong: [
          `The temporary folder of the run run-1 of the stream stream-1 was not removed: ${link} is the place of the temporary folder of a run, and what is there is a link. boros left it as it is: see whose it is and take it away.`,
        ],
      },
    ]);
    expect(listTemporaryFoldersOfJobs(temporary).map((name) => join(temporary, name))).toEqual([link]);
    expect(await statesOfJobs()).toEqual(["lost", "lost", "lost"]);
  });
});
