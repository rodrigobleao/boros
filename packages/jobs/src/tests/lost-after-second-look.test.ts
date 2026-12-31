import { mkdirSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { HEARTBEAT_MS, NEVER_NAMED, PAUSE_BEFORE_SECOND_LOOK_MS } from "../constants.ts";
import { endJobForNow, stopJob, waitForJob } from "../control.ts";
import { runCommand } from "../exec.ts";
import { foldersOfJobsUnderWay, lostStartsOfFolder } from "../index.ts";
import { writeWhole } from "../job-files.ts";
import { leaveOtherJob, OTHER } from "../testing/folders-of-jobs.ts";
import {
  ENDED,
  jobOnMachineInMemory,
  LEADER,
  MARK,
  processOf,
  signalled,
  sleep,
  table,
} from "../testing/machine-in-memory.ts";
import { inspectJob, isUnderWay } from "../where-job-is.ts";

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

const ON_A_WHOLE_SECOND_MS = Date.UTC(2026, 11, 24);
const LOST = { state: "lost" };
const RUNNING = { state: "running", pid: LEADER };

const job = jobOnMachineInMemory();
const allSignals = () => [...signalled(), ...table.killGroup.mock.calls.flat()];
const filesOfJob = () => readdirSync(job.dir).toSorted();
const longPauses = () => sleep.mock.calls.filter(([ms]) => ms === PAUSE_BEFORE_SECOND_LOOK_MS).length;

const leaveJobOutOfNextLooks = (looks: number) => {
  for (let look = 0; look < looks; look++) table.startOf.mockResolvedValueOnce(undefined);
};

const duringTheLongPause = (act: () => void) => {
  sleep.mockImplementation(async (ms) => {
    vi.setSystemTime(Date.now() + ms);
    if (ms === PAUSE_BEFORE_SECOND_LOOK_MS) act();
  });
};

const endJobAtNextShortPause = (seen: unknown[], result: unknown = ENDED.result) => {
  const filesBefore = filesOfJob();
  sleep.mockImplementation(async (ms) => {
    vi.setSystemTime(Date.now() + ms);
    if (ms === PAUSE_BEFORE_SECOND_LOOK_MS || filesOfJob().includes("result.json")) return;
    seen.push(...allSignals(), ...filesOfJob().filter((name) => !filesBefore.includes(name)));
    writeWhole(job.inFolder("result.json"), result);
    job.takeAway(LEADER);
  });
};

describe("a living job that a look leaves out", () => {
  it("is waited for until its own result, and neither signalled nor recorded, after one wrong look", async () => {
    job.machine = [processOf(LEADER)];
    leaveJobOutOfNextLooks(1);
    const seen: unknown[] = [];
    endJobAtNextShortPause(seen);

    expect(await waitForJob(job.dir)).toEqual(ENDED);

    expect(seen).toEqual([]);
    expect(allSignals()).toEqual([]);
    expect(longPauses()).toBe(1);
  });

  it("is waited for after two wrong looks and two more, as long as it signals", async () => {
    job.machine = [processOf(LEADER)];
    leaveJobOutOfNextLooks(4);
    const seen: unknown[] = [];
    let shortPauses = 0;
    sleep.mockImplementation(async (ms) => {
      vi.setSystemTime(Date.now() + ms);
      job.signalLifeAt(Date.now());
      if (ms === PAUSE_BEFORE_SECOND_LOOK_MS) return;
      shortPauses += 1;
      seen.push(...allSignals());
      if (shortPauses === 3) job.leaveResult();
    });

    expect(await waitForJob(job.dir)).toEqual(ENDED);

    expect(seen).toEqual([]);
    expect(longPauses()).toBe(2);
  });

  it("is running when its last sign of life is just older than two heartbeats, whatever two looks say", async () => {
    duringTheLongPause(() => job.signalLifeAt(Date.now() - 2 * HEARTBEAT_MS - 1));
    expect(await inspectJob(job.dir)).toEqual(RUNNING);
    expect(table.startOf).toHaveBeenCalledTimes(2);
  });

  it("is lost only when its last sign of life is older than the pause, and not when it is as old", async () => {
    vi.setSystemTime(ON_A_WHOLE_SECOND_MS);
    duringTheLongPause(() => job.signalLifeAt(Date.now() - PAUSE_BEFORE_SECOND_LOOK_MS));
    expect(await inspectJob(job.dir)).toEqual(RUNNING);
    duringTheLongPause(() => job.signalLifeAt(Date.now() - PAUSE_BEFORE_SECOND_LOOK_MS - 1));
    expect(await inspectJob(job.dir)).toEqual(LOST);
  });

  it("has the count made anew when a look finds it alive", async () => {
    job.machine = [processOf(LEADER)];
    for (let ask = 0; ask < 2; ask++) {
      leaveJobOutOfNextLooks(1);
      expect(await inspectJob(job.dir)).toEqual(RUNNING);
    }
    expect(table.startOf).toHaveBeenCalledTimes(4);
    expect(longPauses()).toBe(2);
  });

  it("is under way for whoever asks once", async () => {
    job.machine = [processOf(LEADER)];
    leaveJobOutOfNextLooks(1);
    expect(await isUnderWay(job.dir)).toBe(true);
    leaveJobOutOfNextLooks(1);
    expect(await foldersOfJobsUnderWay(job.root, 1)).toEqual([job.dir]);
    leaveJobOutOfNextLooks(1);
    expect(await lostStartsOfFolder(job.dir)).toEqual([]);
    expect(longPauses()).toBe(3);
  });

  it("is given its time to end by itself when it is stopped", async () => {
    job.machine = [processOf(LEADER)];
    leaveJobOutOfNextLooks(1);
    const seen: unknown[] = [];
    endJobAtNextShortPause(seen);
    await stopJob(job.dir);
    expect(seen).toEqual(["stopped"]);
    expect(allSignals()).toEqual([]);
  });

  it("is ended as a whole when it is ended for now", async () => {
    job.machine = [processOf(LEADER), processOf(101, { group: LEADER })];
    leaveJobOutOfNextLooks(1);
    await endJobForNow(job.dir);
    expect(table.killGroup).toHaveBeenCalledExactlyOnceWith(LEADER);
    expect(await lostStartsOfFolder(job.dir)).toMatchObject([{ ending: { kind: "ended_by_boros" } }]);
  });

  it("has its command waited for, and nothing is started in its folder", async () => {
    job.machine = [processOf(LEADER)];
    leaveJobOutOfNextLooks(1);
    const seen: unknown[] = [];
    const result = { exitCode: 0, timedOut: false };
    endJobAtNextShortPause(seen, result);
    const spec = { program: "never-run", args: [], cwd: job.root, env: {}, timeoutMs: 1 };
    expect(await runCommand(job.dir, spec)).toEqual(result);
    expect(seen).toEqual([]);
    expect(filesOfJob()).not.toContain("command.json");
  });
});

describe("a job that is gone without a result", () => {
  it("is told lost by exactly two looks with one pause between them, though it signalled until the first", async () => {
    job.signalLifeAt(Date.now() - 1);
    const done: unknown[] = [];
    table.startOf.mockImplementation(async (pid) => void done.push(`look at ${pid}`));
    sleep.mockImplementation(async (ms) => {
      done.push(ms);
      vi.setSystemTime(Date.now() + ms);
    });
    expect(await inspectJob(job.dir)).toEqual(LOST);
    expect(done).toEqual([`look at ${LEADER}`, PAUSE_BEFORE_SECOND_LOOK_MS, `look at ${LEADER}`]);
  });

  it("is told lost by one look and with no pause once its ending is complete", async () => {
    const ending = { start: MARK, processes: [] };
    writeWhole(job.inFolder("endings.json"), [{ ...ending, isComplete: true }]);
    expect(await inspectJob(job.dir)).toEqual(LOST);
    expect(table.startOf).toHaveBeenCalledOnce();
    expect(sleep).not.toHaveBeenCalled();

    writeWhole(job.inFolder("endings.json"), [{ ...ending, isComplete: false }]);
    expect(await inspectJob(job.dir)).toEqual(LOST);
    expect(longPauses()).toBe(1);
  });

  it("is told lost with no look and no pause when boros wrote that it never named itself", async () => {
    writeWhole(job.inFolder("job.json"), { pid: LEADER, startedAt: NEVER_NAMED });
    expect(await inspectJob(job.dir)).toEqual(LOST);
    expect(table.startOf).not.toHaveBeenCalled();
    expect(sleep).not.toHaveBeenCalled();
  });

  it("is told lost by two looks, and keeps no other from being listed, when its endings cannot be read", async () => {
    mkdirSync(job.inFolder("endings.json"));
    expect(await inspectJob(job.dir)).toEqual(LOST);
    expect(table.startOf).toHaveBeenCalledTimes(2);
    expect(longPauses()).toBe(1);

    const other = leaveOtherJob(job);
    job.machine = [processOf(200)];
    expect(await foldersOfJobsUnderWay(job.root, 1)).toEqual([other]);
  });

  it("shares one pause with the others when the jobs under way are listed, each with its own answer", async () => {
    const endsMeanwhile = leaveOtherJob(job, "ends-meanwhile");
    const isAlive = leaveOtherJob(job, "is-alive");
    leaveOtherJob(job, "over", { "endings.json": [{ start: OTHER, processes: [], isComplete: true }] });
    duringTheLongPause(() => {
      job.machine = [processOf(200)];
      writeWhole(join(endsMeanwhile, "result.json"), null);
    });
    expect(await foldersOfJobsUnderWay(job.root, 1)).toEqual([isAlive]);
    expect(longPauses()).toBe(1);
  });
});

describe("a job that leaves its result while it is looked for", () => {
  it("is told with the result that it left while its process was looked for", async () => {
    table.startOf.mockImplementationOnce(async () => job.leaveResult());
    expect(await inspectJob(job.dir)).toEqual(ENDED);
    expect(sleep).not.toHaveBeenCalled();
  });

  it("is told with the result that it left in the pause between the two looks", async () => {
    duringTheLongPause(() => job.leaveResult());
    expect(await waitForJob(job.dir)).toEqual(ENDED);
    expect(table.startOf).toHaveBeenCalledTimes(2);
  });

  it("is told with the result that it left during the second look", async () => {
    leaveJobOutOfNextLooks(1);
    table.startOf.mockImplementationOnce(async () => job.leaveResult());
    expect(await inspectJob(job.dir)).toEqual(ENDED);
  });
});

describe("a folder that is taken away during the second look", () => {
  it("is of no lost job, and whoever waits is told that nothing is there", async () => {
    leaveJobOutOfNextLooks(1);
    table.startOf.mockImplementationOnce(async () => rmSync(job.dir, { recursive: true }));
    expect(await waitForJob(job.dir)).toEqual({ state: "absent" });
  });
});
