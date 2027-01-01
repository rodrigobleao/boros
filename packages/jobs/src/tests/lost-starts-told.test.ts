import { mkdirSync, rmSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { LONGEST_OUTPUT_END_BYTES } from "../constants.ts";
import { markStopped, waitForJob } from "../control.ts";
import {
  emptyFolderButForEndings,
  endProcessesLeftByEndedJobs,
  findLastStartIfLost,
  isEndOfOutputCut,
  type LostStart,
  lostStartsOfFolder,
  processesEndedAfterJobs,
} from "../index.ts";
import { ended, failed, leaveFolder, leaveOtherJob, OTHER } from "../testing/folders-of-jobs.ts";
import { LIFE_OF_LOST_JOB, leaveOutputOfStart, leaveSignsOfLife } from "../testing/lost-jobs.ts";
import { jobOnMachineInMemory, MARK, marked, processOf, record } from "../testing/machine-in-memory.ts";

vi.mock("../machine-processes.ts", async (actual) => ({
  ...(await actual<object>()),
  ...(await import("../testing/machine-in-memory.ts")).looks,
}));
vi.mock("../process-table.ts", async (actual) => ({
  ...(await actual<object>()),
  ...(await import("../testing/machine-in-memory.ts")).table,
}));
vi.mock("node:timers/promises", async () => ({
  setTimeout: (await import("../testing/machine-in-memory.ts")).sleep,
}));

const job = jobOnMachineInMemory();

const FIRST: LostStart = { start: "an earlier start", ending: { kind: "exit_code", exitCode: 7 } };
const SECOND: LostStart = { start: MARK, ending: { kind: "signal", signal: "SIGKILL" }, ranForMs: 40 };
const FOUND_OVER: LostStart = {
  start: MARK,
  ending: { kind: "not_known" },
  ...LIFE_OF_LOST_JOB,
  outputEnd: "half way\n",
};

const lost = (folder: string, each: LostStart) => ({ kind: "lost", folder, start: each.start, lost: each });

function leaveLostWithLifeAndOutput(): void {
  leaveSignsOfLife(job.dir);
  leaveOutputOfStart(job.dir, MARK, "of an earlier start\n", "half way\n");
}

describe("the lost starts of the jobs under a folder", () => {
  it("are told with all that the folder keeps when they are found over, before the processes that they left, and the same when asked again", async () => {
    leaveLostWithLifeAndOutput();
    job.machine = [marked(301)];
    expect(await processesEndedAfterJobs(job.root, 1)).toEqual([]);

    const told = [lost(job.dir, FOUND_OVER), ended(job.dir, MARK, 1)];
    expect(await endProcessesLeftByEndedJobs(job.root, 1)).toEqual(told);
    expect(await endProcessesLeftByEndedJobs(job.root, 1)).toEqual(told);
    expect(await processesEndedAfterJobs(job.root, 1)).toEqual(told);
    expect(await processesEndedAfterJobs(job.dir, 0)).toEqual(told);
  });

  it("are told each, folder by folder, also of a job that runs again and of one whose folder was emptied", async () => {
    leaveFolder(job, "job", { "lost.json": [FIRST, SECOND] });
    const other = leaveOtherJob(job, "other", { "lost.json": [FIRST] });
    emptyFolderButForEndings(other);
    job.startAgainInFolder("77dd-second", 500);
    job.machine = [processOf(500)];

    const told = [lost(job.dir, FIRST), lost(job.dir, SECOND), lost(other, FIRST)];
    expect(await endProcessesLeftByEndedJobs(job.root, 1)).toEqual(told);
    expect(job.pidsLeft()).toEqual([500]);
  });

  it("keep neither the processes that were ended nor another folder from being told when they cannot be read", async () => {
    const complete = { start: OTHER, processes: [record(401)], isComplete: true };
    leaveFolder(job, "job", { "endings.json": [{ ...complete, start: MARK }] });
    mkdirSync(job.inFolder("lost.json"));
    const other = leaveOtherJob(job, "other", { "endings.json": [complete], "lost.json": [FIRST] });

    expect(await processesEndedAfterJobs(job.root, 1)).toEqual([
      ended(job.dir, MARK, 1),
      lost(other, FIRST),
      ended(other, OTHER, 1),
      failed(job.dir, expect.stringContaining("EISDIR")),
    ]);
  });
});

describe("the last start of a folder", () => {
  it("is told when it is lost, whether it is kept yet or not, and no earlier one is taken for it", async () => {
    leaveFolder(job, "job", { "lost.json": [FIRST] });
    leaveLostWithLifeAndOutput();
    expect(await findLastStartIfLost(job.dir)).toEqual(FOUND_OVER);
    expect(await lostStartsOfFolder(job.dir)).toEqual([FIRST, FOUND_OVER]);

    await waitForJob(job.dir);
    leaveSignsOfLife(job.dir, new Date("2026-12-24T11:00:00Z"));
    expect(await findLastStartIfLost(job.dir)).toEqual(FOUND_OVER);
    expect(await lostStartsOfFolder(job.dir)).toEqual([FIRST, FOUND_OVER]);
  });

  it("is none when it runs, left its result, was told to stop, or never was", async () => {
    leaveFolder(job, "job", { "lost.json": [FIRST] });
    job.machine = [processOf(100)];
    expect(await findLastStartIfLost(job.dir)).toBeUndefined();
    job.machine = [];
    markStopped(job.dir);
    expect(await findLastStartIfLost(job.dir)).toBeUndefined();
    rmSync(job.inFolder("stopped"));
    job.leaveResult();
    expect(await findLastStartIfLost(job.dir)).toBeUndefined();
    expect(await findLastStartIfLost(job.inFolder("missing"))).toBeUndefined();
  });
});

describe("the end of an output that was kept", () => {
  it.each([
    { outputEnd: undefined, isCut: false },
    { outputEnd: "a".repeat(LONGEST_OUTPUT_END_BYTES - 1), isCut: false },
    { outputEnd: "a".repeat(LONGEST_OUTPUT_END_BYTES), isCut: true },
    { outputEnd: "é".repeat(LONGEST_OUTPUT_END_BYTES / 2), isCut: true },
  ])("may be cut at its start only when it fills the bytes that are kept: $isCut", ({ outputEnd, isCut }) => {
    expect(isEndOfOutputCut({ outputEnd })).toBe(isCut);
  });
});
