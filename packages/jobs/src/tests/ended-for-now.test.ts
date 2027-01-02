import { existsSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { endJobForNow, stopJob, wasJobEndedForNow } from "../control.ts";
import { countEndedProcessesOfEachStart, stopMarkOf } from "../index.ts";
import { writeWhole } from "../job-files.ts";
import {
  ENDED,
  jobOnMachineInMemory,
  LEADER,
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

const LONGEST_PAUSE_MS = 100;
const LOOKS_BEFORE_IT_NAMES_ITSELF = 12;

const job = jobOnMachineInMemory();
const leaderWithGroupAndOutsider = () => [
  marked(LEADER),
  marked(200, { parent: LEADER, group: LEADER }),
  marked(301, { parent: LEADER }),
];

describe("a job that is ended for now", () => {
  it("is ended with its group and with what left it, and no mark is left", async () => {
    const stranger = processOf(400);
    job.machine = [...leaderWithGroupAndOutsider(), stranger];

    await endJobForNow(job.dir);

    expect(job.machine).toEqual([stranger]);
    expect(table.killGroup).toHaveBeenCalledExactlyOnceWith(LEADER);
    expect(await inspectJob(job.dir)).toEqual({ state: "lost" });
    expect(existsSync(stopMarkOf(job.dir))).toBe(false);
    expect(wasJobEndedForNow(job.dir)).toBe(true);
    expect(countEndedProcessesOfEachStart(job.dir)).toEqual([{ start: MARK, count: 1 }]);
  });

  it("keeps the result that it had left, and what it left running is ended", async () => {
    job.leaveResult();
    job.machine = [marked(301)];
    await endJobForNow(job.dir);
    expect(await inspectJob(job.dir)).toEqual(ENDED);
    expect(signalled()).toEqual([301]);
    expect(wasJobEndedForNow(job.dir)).toBe(false);
  });

  it("waits for a job that is starting to name itself, and then ends it", async () => {
    rmSync(job.inFolder("job.json"));
    job.machine = [marked(LEADER)];
    let looks = 0;
    sleep.mockImplementation(async () => {
      looks += 1;
      if (looks === LOOKS_BEFORE_IT_NAMES_ITSELF) writeWhole(job.inFolder("job.json"), record(LEADER));
    });

    await endJobForNow(job.dir);

    expect(job.machine).toEqual([]);
    expect(Math.max(...sleep.mock.calls.map(([ms]) => Number(ms)))).toBe(LONGEST_PAUSE_MS);
    expect(await inspectJob(job.dir)).toEqual({ state: "lost" });
  });

  it("may be ended twice, and the second time nothing is signalled", async () => {
    job.machine = leaderWithGroupAndOutsider();
    await endJobForNow(job.dir);
    const before = signalled();
    await endJobForNow(job.dir);
    expect(signalled()).toEqual(before);
    expect(table.killGroup).toHaveBeenCalledOnce();
  });

  it("leaves no folder and no file where no job ever was", async () => {
    await endJobForNow(join(job.root, "never"));
    expect(readdirSync(job.root)).toEqual(["job"]);
  });

  it("keeps the mark of a job that was stopped", async () => {
    await stopJob(job.dir);
    await endJobForNow(job.dir);
    expect(existsSync(stopMarkOf(job.dir))).toBe(true);
  });
});
