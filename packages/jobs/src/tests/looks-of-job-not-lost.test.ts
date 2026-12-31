import { chmodSync, mkdirSync, readdirSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { waitForJob } from "../control.ts";
import { endProcessesLeftByEndedJobs, foldersOfJobsUnderWay } from "../index.ts";
import {
  ENDED,
  jobOnMachineInMemory,
  LEADER,
  looks as lists,
  MARK,
  marked,
  NO_ANSWER,
  processOf,
  signalled,
  sleep,
  table,
} from "../testing/machine-in-memory.ts";
import { inspectJob } from "../where-job-is.ts";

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

const LOST = { state: "lost" };
const RUNNING = { state: "running", pid: LEADER };

const job = jobOnMachineInMemory();
const hasLooks = () => readdirSync(job.dir).includes("looks.json");

describe("a job that is not lost", () => {
  it.each([
    { what: "is running", leaveOut: () => {} },
    {
      what: "is found alive after one look said gone",
      leaveOut: () => table.startOf.mockResolvedValueOnce(undefined),
    },
    {
      what: "is found alive after a look said gone and one nothing",
      leaveOut: () => table.startOf.mockResolvedValueOnce(undefined).mockRejectedValueOnce(NO_ANSWER),
    },
  ])("leaves no looks when it $what", async ({ leaveOut }) => {
    job.machine = [processOf(LEADER)];
    leaveOut();
    expect(await inspectJob(job.dir)).toEqual(RUNNING);
    expect(hasLooks()).toBe(false);
  });

  it("leaves no looks when it signalled between two that said gone, nor any of an earlier judgment", async () => {
    await inspectJob(job.dir);
    expect(hasLooks()).toBe(true);
    sleep.mockImplementation(async (ms) => {
      vi.setSystemTime(Date.now() + ms);
      job.signalLifeAt(Date.now());
    });
    expect(await inspectJob(job.dir)).toEqual(RUNNING);
    expect(hasLooks()).toBe(false);
  });

  it("leaves no looks when it left a result, before or during the look or while it was being ended", async () => {
    job.leaveResult();
    expect(await inspectJob(job.dir)).toEqual(ENDED);
    expect(hasLooks()).toBe(false);

    job.startAgainInFolder(MARK, LEADER);
    await inspectJob(job.dir);
    table.startOf.mockImplementationOnce(async () => job.leaveResult());
    expect(await inspectJob(job.dir)).toEqual(ENDED);
    expect(hasLooks()).toBe(false);

    job.startAgainInFolder(MARK, LEADER);
    lists.listMarkedProcesses.mockImplementationOnce(async () => {
      expect(hasLooks()).toBe(true);
      job.leaveResult();
      return [];
    });
    expect(await waitForJob(job.dir)).toEqual(ENDED);
    expect(hasLooks()).toBe(false);
  });

  it("leaves no looks when it never named itself, since its process was never looked at", async () => {
    job.loseBeforeItNamedItself();
    expect(await waitForJob(job.dir)).toEqual(LOST);
    expect(hasLooks()).toBe(false);
  });
});

describe("a job whose looks cannot be kept", () => {
  const isAnsweredAsEver = async () => {
    job.machine = [marked(301)];
    expect(await inspectJob(job.dir)).toEqual(LOST);
    job.machine = [processOf(LEADER), marked(301)];
    expect(await inspectJob(job.dir)).toEqual(RUNNING);
    expect(await foldersOfJobsUnderWay(job.root, 1)).toEqual([job.dir]);
  };

  it("is answered as ever when the file of its looks cannot be read or written", async () => {
    chmodSync(job.dir, 0o500);
    try {
      await isAnsweredAsEver();
    } finally {
      chmodSync(job.dir, 0o700);
    }
    expect(hasLooks()).toBe(false);

    mkdirSync(job.inFolder("looks.json"));
    await isAnsweredAsEver();
    job.machine = [marked(301)];
    await endProcessesLeftByEndedJobs(job.root, 1);
    expect(signalled()).toEqual([301]);
    job.leaveResult();
    expect(await waitForJob(job.dir)).toEqual(ENDED);
  });
});
