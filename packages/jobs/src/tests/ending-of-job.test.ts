import { readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { ORPHAN_MARGIN_MS, PAUSE_BEFORE_SECOND_LOOK_MS, REAP_POLL_MS } from "../constants.ts";
import { reapJob, waitForJob } from "../control.ts";
import { countEndedProcessesOfEachStart } from "../index.ts";
import { writeWhole } from "../job-files.ts";
import {
  ENDED,
  jobOnMachineInMemory,
  LEADER,
  looks,
  MARK,
  marked,
  processOf,
  record,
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

const job = jobOnMachineInMemory();
const counts = () => countEndedProcessesOfEachStart(job.dir);

describe("what a job left outside its group", () => {
  it("is ended before the end of the job is told, by its mark and by its list, and counted", async () => {
    job.leaveResult();
    writeWhole(job.inFolder("processes.json"), [record(302)]);
    job.machine = [processOf(1, { parent: 0 }), marked(301), processOf(302), processOf(303, { parent: 302 })];

    expect(await waitForJob(job.dir)).toEqual(ENDED);

    expect(job.pidsLeft()).toEqual([1]);
    expect(counts()).toEqual([{ start: MARK, count: 3 }]);
    expect(table.killGroup).not.toHaveBeenCalled();
    expect(statSync(job.inFolder("endings.json")).mode & 0o777).toBe(0o600);
  });

  it("is written down before any of it is signalled, and its number is not told before all is done", async () => {
    job.machine = [marked(301), marked(302)];
    const whenSignalled: unknown[] = [];
    table.kill.mockImplementation((pid) => {
      whenSignalled.push([JSON.parse(readFileSync(job.inFolder("endings.json"), "utf8")), counts()]);
      job.takeAway(pid);
    });
    await waitForJob(job.dir);

    const noted = [{ start: MARK, processes: [record(301), record(302)], isComplete: false }];
    expect(whenSignalled).toEqual([
      [noted, []],
      [noted, []],
    ]);
    expect(counts()).toEqual([{ start: MARK, count: 2 }]);
  });

  it("is looked for again until a look finds none, since a process may start another before it ends", async () => {
    job.machine = [marked(301)];
    table.kill.mockImplementationOnce((pid) => {
      job.takeAway(pid);
      job.machine = [...job.machine, marked(302)];
    });
    await waitForJob(job.dir);
    expect(signalled()).toEqual([301, 302]);
    expect(counts()).toEqual([{ start: MARK, count: 2 }]);
  });

  it("holds what a process of it started between the two looks that come before the signal", async () => {
    job.machine = [marked(301)];
    looks.listLivingProcesses.mockImplementationOnce(async () => {
      job.machine = [...job.machine, processOf(302, { parent: 301 })];
      return job.withoutMarks();
    });
    await waitForJob(job.dir);
    expect(signalled()).toEqual([301, 302]);
    expect(counts()).toEqual([{ start: MARK, count: 2 }]);
  });

  it("is looked for again when all that was found ended by itself, since it may have started another", async () => {
    job.machine = [marked(301)];
    looks.listLivingProcesses.mockImplementationOnce(async () => {
      job.machine = [marked(302)];
      return job.withoutMarks();
    });
    await waitForJob(job.dir);
    expect(signalled()).toEqual([302]);
    expect(counts()).toEqual([{ start: MARK, count: 1 }]);
    expect(sleep.mock.calls).toEqual([[PAUSE_BEFORE_SECOND_LOOK_MS], [REAP_POLL_MS], [REAP_POLL_MS]]);
  });

  it("is zero when nothing was left, and then the machine is looked at once", async () => {
    job.machine = [processOf(1)];
    await waitForJob(job.dir);
    expect(counts()).toEqual([{ start: MARK, count: 0 }]);
    expect(looks.listMarkedProcesses).toHaveBeenCalledOnce();
    expect(looks.listLivingProcesses).not.toHaveBeenCalled();
    expect(sleep.mock.calls).toEqual([[PAUSE_BEFORE_SECOND_LOOK_MS]]);
  });
});

describe("what the ending of a job never signals", () => {
  it("is anything of a job that is starting or running, while somebody waits for it to be over", async () => {
    rmSync(job.inFolder("job.json"));
    job.machine = [processOf(LEADER), marked(301)];
    const signalledSoFar: unknown[] = [];
    const lookAtSignals = () => signalledSoFar.push(...signalled(), ...table.killGroup.mock.calls);
    sleep.mockImplementationOnce(async () => {
      lookAtSignals();
      writeWhole(job.inFolder("job.json"), record(LEADER));
    });
    sleep.mockImplementationOnce(async () => {
      lookAtSignals();
      job.leaveResult();
      job.takeAway(LEADER);
    });
    expect(await waitForJob(job.dir)).toEqual(ENDED);
    expect(signalledSoFar).toEqual([]);
    expect(signalled()).toEqual([301]);
  });

  it("is a process of another job, one of no job, and the one that does the ending", async () => {
    const others = [
      processOf(200, { marks: ["22bb-other"] }),
      processOf(201, { parent: 200, marks: ["22bb-other"] }),
      processOf(400),
    ];
    const asking = marked(process.pid, { parent: 301 });
    job.machine = [...others, asking, marked(301)];
    await waitForJob(job.dir);
    expect(signalled()).toEqual([301]);
    expect(table.killGroup).not.toHaveBeenCalled();
    expect(counts()).toEqual([{ start: MARK, count: 1 }]);
  });

  it("is a process whose number was given to another program since the look before", async () => {
    job.machine = [marked(301), marked(302)];
    looks.listLivingProcesses.mockImplementationOnce(async () => {
      job.takeAway(301);
      job.machine = [processOf(301, { startedAt: "tick 9999" }), ...job.machine];
      return job.withoutMarks();
    });
    await waitForJob(job.dir);
    expect(signalled()).toEqual([302]);
    expect(counts()).toEqual([{ start: MARK, count: 1 }]);
  });

  it("is a program that was given the number of the job itself, with its group", async () => {
    job.machine = [processOf(LEADER, { startedAt: "tick 9999" }), processOf(101, { group: LEADER })];
    job.startedAfterTheJob = [LEADER, 101];
    await waitForJob(job.dir);
    expect(job.pidsLeft()).toEqual([LEADER, 101]);
    expect(table.killGroup).not.toHaveBeenCalled();
  });
});

describe("the group of a job that is ended", () => {
  it("goes first, as a whole while the job is alive, and what ends with it is not counted", async () => {
    job.machine = [
      processOf(LEADER),
      processOf(101, { parent: LEADER, group: LEADER }),
      marked(102, { group: LEADER }),
      marked(301),
    ];
    job.startedAfterTheJob = [102];
    table.killGroup.mockImplementationOnce(() => job.takeAway(LEADER));
    table.kill.mockImplementationOnce((pid) => {
      expect(looks.listMarkedProcesses).not.toHaveBeenCalled();
      job.takeAway(pid);
    });
    await reapJob(job.dir);

    expect(table.killGroup.mock.calls).toEqual([[LEADER]]);
    expect(signalled()).toEqual([101, 102, 301]);
    expect(counts()).toEqual([{ start: MARK, count: 1 }]);
  });

  it("is waited for, and what ended while the job was still there is not counted", async () => {
    job.machine = [processOf(LEADER), marked(301)];
    table.killGroup.mockReturnValue(true);
    table.kill.mockReturnValue(true);
    sleep.mockImplementationOnce(async () => job.takeAway(LEADER, 301));
    await reapJob(job.dir);
    expect(counts()).toEqual([{ start: MARK, count: 0 }]);
  });

  it("holds what started up to the margin after the last sign of the job, and nothing that started later", async () => {
    const lastSign = new Date("2026-12-24T10:00:00Z");
    writeFileSync(job.inFolder("alive"), "");
    utimesSync(job.inFolder("alive"), lastSign, lastSign);
    job.machine = [processOf(101, { group: LEADER }), processOf(102, { group: LEADER })];
    const atTheMargin = lastSign.getTime() + ORPHAN_MARGIN_MS;
    table.membersOf.mockImplementation(async () =>
      job.pidsLeft().map((pid) => ({ pid, startedAtMs: pid === 101 ? atTheMargin : atTheMargin + 1 })),
    );
    await reapJob(job.dir);
    expect(signalled()).toEqual([101]);
    expect(job.pidsLeft()).toEqual([102]);
  });
});

describe("a job that is alive", () => {
  it("is running, with the number of its process", async () => {
    job.machine = [processOf(LEADER)];
    expect(await inspectJob(job.dir)).toEqual({ state: "running", pid: LEADER });
  });
});

describe("a job that never named itself", () => {
  it("has its processes ended by their mark once it is lost", async () => {
    job.loseBeforeItNamedItself();
    job.machine = [marked(LEADER)];
    expect(await waitForJob(job.dir)).toEqual({ state: "lost" });
    expect(job.pidsLeft()).toEqual([]);
    expect(counts()).toEqual([{ start: MARK, count: 1 }]);
  });

  const nameItselfDuringTheListing = () => {
    job.loseBeforeItNamedItself();
    job.machine = [marked(LEADER), marked(301, { parent: LEADER })];
    looks.listMarkedProcesses.mockImplementationOnce(async () => {
      job.nameItself(LEADER);
      return job.machine;
    });
  };

  it("is waited for, and not signalled, when it names itself while what it left is being ended", async () => {
    nameItselfDuringTheListing();
    const signalledBeforeResult: unknown[] = [];
    sleep.mockImplementationOnce(async () => {
      signalledBeforeResult.push(...signalled(), ...table.killGroup.mock.calls);
      job.leaveResult();
      job.takeAway(LEADER);
    });
    expect(await waitForJob(job.dir)).toEqual(ENDED);
    expect(signalledBeforeResult).toEqual([]);
    expect(table.killGroup).not.toHaveBeenCalled();
    expect(signalled()).toEqual([301]);
    expect(counts()).toEqual([{ start: MARK, count: 1 }]);
  });

  it("is ended with its group and with what is outside it, when it names itself while it is ended on purpose", async () => {
    nameItselfDuringTheListing();
    await reapJob(job.dir);
    expect(table.killGroup.mock.calls).toEqual([[LEADER]]);
    expect(signalled()).toEqual([301]);
    expect(job.pidsLeft()).toEqual([]);
    expect(counts()).toEqual([{ start: MARK, count: 1 }]);
  });

  it("is left alone while it is starting, and so is a folder where nothing ran", async () => {
    rmSync(job.inFolder("job.json"));
    job.machine = [marked(LEADER)];
    await reapJob(job.dir);
    rmSync(job.dir, { recursive: true });
    expect(await waitForJob(job.dir)).toEqual({ state: "absent" });
    expect(looks.listMarkedProcesses).not.toHaveBeenCalled();
    expect(job.pidsLeft()).toEqual([LEADER]);
    expect(counts()).toEqual([]);
  });
});
