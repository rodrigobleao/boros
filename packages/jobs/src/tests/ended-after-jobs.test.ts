import { chmodSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { emptyFolderButForEndings, processesEndedAfterJobs } from "../index.ts";
import {
  ended,
  failed,
  leaveFolder,
  leaveOtherJob,
  looksAtMachine,
  NEVER_LISTED,
  OTHER,
} from "../testing/folders-of-jobs.ts";
import { jobOnMachineInMemory, MARK, marked, record, signalled } from "../testing/machine-in-memory.ts";

vi.mock("../machine-processes.ts", async (actual) => ({
  ...(await actual<object>()),
  ...(await import("../testing/machine-in-memory.ts")).looks,
}));
vi.mock("../process-table.ts", async (actual) => ({
  ...(await actual<object>()),
  ...(await import("../testing/machine-in-memory.ts")).table,
}));

const job = jobOnMachineInMemory();
const before = { start: "an earlier start", processes: [record(301), record(302)], isComplete: true };
const complete = { start: OTHER, processes: [record(401)], isComplete: true };

describe("what was ended after jobs, when only their folders are asked", () => {
  it("is told for each start whose ending is complete and ended any, with nothing listed or signalled", async () => {
    const cutShort = { start: MARK, processes: [record(303)], isComplete: false };
    leaveFolder(job, "job", { "endings.json": [before, cutShort] });
    const other = leaveOtherJob(job, "other", { "endings.json": [complete] });
    leaveOtherJob(job, "nothing-left", { "endings.json": [{ ...complete, processes: [] }] });
    job.machine = [marked(303)];

    const told = [ended(job.dir, "an earlier start", 2), ended(other, OTHER, 1)];
    for (const _time of ["first", "second"]) {
      const answered = await processesEndedAfterJobs(job.root, 1);
      expect(answered).toHaveLength(told.length);
      expect(answered).toEqual(expect.arrayContaining(told));
    }
    expect(looksAtMachine()).toEqual(NEVER_LISTED);
    expect(signalled()).toEqual([]);
  });

  it("is told of the one folder that is asked for, and is nothing where there is none", async () => {
    leaveFolder(job, "job", { "endings.json": [before] });
    leaveOtherJob(job, "other", { "endings.json": [complete] });
    expect(await processesEndedAfterJobs(job.dir, 0)).toEqual([ended(job.dir, "an earlier start", 2)]);
    expect(await processesEndedAfterJobs(join(job.root, "missing"), 0)).toEqual([]);
    expect(await processesEndedAfterJobs(join(job.root, "missing"), 1)).toEqual([]);
  });

  it("is told though the folder of another job cannot be read, which is told with why", async () => {
    mkdirSync(job.inFolder("endings.json"));
    const other = leaveOtherJob(job, "other", { "endings.json": [complete] });
    expect(await processesEndedAfterJobs(job.root, 1)).toEqual([
      ended(other, OTHER, 1),
      failed(job.dir, expect.stringContaining("EISDIR")),
    ]);
  });

  it("is told though a folder on the way to other jobs may not be opened, which is told with why", async () => {
    const other = leaveOtherJob(job, "stream/run", { "endings.json": [complete] });
    chmodSync(job.dir, 0o000);
    try {
      expect(await processesEndedAfterJobs(job.root, 2)).toEqual([
        ended(other, OTHER, 1),
        failed(job.dir, expect.stringContaining("EACCES")),
      ]);
    } finally {
      chmodSync(job.dir, 0o700);
    }
  });
});

describe("the folder of a job that is emptied for another one", () => {
  it("keeps what was ended in it and nothing else, also when it is emptied twice", async () => {
    leaveFolder(job, "job/tmp/store", { "package.json": "kept by the command" });
    leaveFolder(job, "job", { "endings.json": [before], "result.json": null });
    writeFileSync(job.inFolder("stopped"), "");

    for (const _time of ["first", "second"]) {
      emptyFolderButForEndings(job.dir);
      expect(readdirSync(job.dir)).toEqual(["endings.json"]);
      expect(await processesEndedAfterJobs(job.dir, 0)).toEqual([ended(job.dir, "an earlier start", 2)]);
    }
  });

  it("is left empty when nothing was ended in it", () => {
    emptyFolderButForEndings(job.dir);
    expect(readdirSync(job.dir)).toEqual([]);
  });
});
