import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { JOB_FILE } from "../constants.ts";
import { foldersOfJobsUnderWay } from "../index.ts";
import { writeWhole } from "../job-files.ts";
import { ownStart } from "../process-table.ts";

const top = mkdtempSync(join(tmpdir(), "boros-running-jobs-under-way-"));
afterAll(() => rmSync(top, { recursive: true, force: true }));

function leaveJobOfThisProcessIn(folder: string, startedAt: string): void {
  mkdirSync(folder, { recursive: true });
  writeWhole(join(folder, JOB_FILE), { pid: process.pid, startedAt });
}

describe("the folders of the jobs under way whose processes are alive", () => {
  it.each([
    { depth: 2, running: ["stream-1/run-1", "stream-1/run-2", "stream-2/run-1"], lost: "stream-1/run-3" },
    {
      depth: 3,
      running: ["stream-1/round-1/1-lint", "stream-1/round-2/1-lint", "stream-2/round-1/1-lint"],
      lost: "stream-1/round-1/2-tests",
    },
  ])(
    "are all of them at depth $depth, without the one whose process is another by now",
    async ({ depth, running, lost }) => {
      const root = join(top, `depth-${depth}`);
      const folders = running.map((job) => join(root, job));
      for (const folder of folders) leaveJobOfThisProcessIn(folder, ownStart());
      leaveJobOfThisProcessIn(join(root, lost), "the start of a process that ended");

      expect((await foldersOfJobsUnderWay(root, depth)).sort()).toEqual(folders);
    },
  );
});
