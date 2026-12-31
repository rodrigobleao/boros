import { mkdirSync, readdirSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { PAUSE_BEFORE_SECOND_LOOK_MS } from "../constants.ts";
import { endProcessesLeftByEndedJobs } from "../index.ts";
import { ended, failed, leaveOtherJob, OTHER, ofOther } from "../testing/folders-of-jobs.ts";
import {
  jobOnMachineInMemory,
  LEADER,
  looks,
  marked,
  processOf,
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

const job = jobOnMachineInMemory();
const endAll = () => endProcessesLeftByEndedJobs(job.root, 1);
const filesOfJob = () => readdirSync(job.dir).toSorted();
const longPauses = () => sleep.mock.calls.filter(([ms]) => ms === PAUSE_BEFORE_SECOND_LOOK_MS).length;

function leaveLeaderOutOfTheList(): void {
  const listed = job.machine.filter(({ pid }) => pid !== LEADER);
  looks.listMarkedProcesses.mockResolvedValueOnce(listed);
  table.listMembersOfEveryGroup.mockResolvedValueOnce(
    listed.map(({ pid, group }) => ({ pid, group, startedAtMs: 0 })),
  );
}

describe("a living job that the list of the machine left out", () => {
  it.each([
    { what: "nothing of it was listed", started: [] },
    { what: "what it started was listed", started: [marked(301), processOf(101, { group: LEADER })] },
  ])("is neither signalled nor recorded, when $what, and the others are ended", async ({ started }) => {
    const other = leaveOtherJob(job, "other", { "result.json": null });
    job.machine = [processOf(LEADER), ...started, ofOther(401)];
    const before = { machine: job.machine.slice(0, -1), files: filesOfJob() };
    leaveLeaderOutOfTheList();

    expect(await endAll()).toEqual([ended(other, OTHER, 1)]);

    expect(job.machine).toEqual(before.machine);
    expect(filesOfJob()).toEqual(before.files);
    expect(table.killGroup).not.toHaveBeenCalled();
  });

  it("is left alone when the second look leaves it out too, since it signals", async () => {
    job.machine = [processOf(LEADER), marked(301)];
    const before = { machine: job.machine, files: [...filesOfJob(), "alive"].toSorted() };
    leaveLeaderOutOfTheList();
    table.startOf.mockResolvedValueOnce(undefined);
    job.signalLifeAt(Date.now());
    expect(await endAll()).toEqual([]);
    expect(job.machine).toEqual(before.machine);
    expect(filesOfJob()).toEqual(before.files);
  });

  it("is left alone when it was late to name itself and the look before its ending leaves it out", async () => {
    job.loseBeforeItNamedItself();
    job.machine = [processOf(LEADER), marked(301)];
    looks.listMarkedProcesses.mockImplementationOnce(async () => [marked(301)]);
    leaveOtherJob(job, "other");
    let looksAtLeader = 0;
    table.startOf.mockImplementation(async (pid) => {
      if (pid === LEADER) looksAtLeader += 1;
      return undefined;
    });
    sleep.mockImplementationOnce(async () => {
      job.nameItself(LEADER);
      job.signalLifeAt(Date.now());
    });
    await endAll();
    expect(looksAtLeader).toBe(1);
    expect(job.pidsLeft()).toEqual([LEADER, 301]);
  });
});

describe("a living job that is on the list of the machine", () => {
  it("costs no pause and no look at its process, wherever on the list it is", async () => {
    job.machine = [processOf(1, { parent: 0 }), processOf(LEADER), marked(301)];
    expect(await endAll()).toEqual([]);
    expect(table.startOf).not.toHaveBeenCalled();
    expect(sleep).not.toHaveBeenCalled();
    expect(job.pidsLeft()).toEqual([1, LEADER, 301]);
  });
});

describe("a job that cannot be read at the second look", () => {
  it("does not keep the others from being ended, and nothing that it left is signalled", async () => {
    const other = leaveOtherJob(job);
    job.machine = [marked(301), ofOther(401)];
    sleep.mockImplementationOnce(async () => void mkdirSync(job.inFolder("result.json")));
    expect(await endAll()).toEqual([
      ended(other, OTHER, 1),
      failed(job.dir, expect.stringContaining("EISDIR")),
    ]);
    expect(job.pidsLeft()).toEqual([301]);
  });
});

describe("a lost job that nobody waited for", () => {
  it("is told lost with no pause once it was found over with nothing left", async () => {
    await endAll();
    expect(longPauses()).toBe(1);
    table.startOf.mockClear();
    expect(await inspectJob(job.dir)).toEqual({ state: "lost" });
    expect(await endAll()).toEqual([]);
    expect(table.startOf).toHaveBeenCalledOnce();
    expect(longPauses()).toBe(1);
  });

  it("has nothing signalled and nothing recorded before the second look", async () => {
    job.machine = [marked(301)];
    const before = filesOfJob();
    const seen: unknown[] = [];
    table.startOf.mockImplementationOnce(async () => {
      seen.push(job.pidsLeft(), filesOfJob());
      return undefined;
    });
    await endAll();
    expect(seen).toEqual([[301], before]);
    expect(job.pidsLeft()).toEqual([]);
    expect(longPauses()).toBe(1);
  });
});
