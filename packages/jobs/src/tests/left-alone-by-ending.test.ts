import { chmodSync, mkdirSync, rmSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { endProcessesLeftByEndedJobs } from "../index.ts";
import { writeWhole } from "../job-files.ts";
import { ended, failed, leaveFolder, leaveOtherJob, OTHER, ofOther } from "../testing/folders-of-jobs.ts";
import {
  jobOnMachineInMemory,
  LEADER,
  looks,
  MARK,
  marked,
  processOf,
  record,
  table,
} from "../testing/machine-in-memory.ts";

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

const LONG_AGO = new Date(0);

const job = jobOnMachineInMemory();
const endAll = async (depth = 1) =>
  (await endProcessesLeftByEndedJobs(job.root, depth)).filter(({ kind }) => kind !== "lost");

describe("what is left alone while the rest is ended", () => {
  it("is a job that runs and one that is starting, with everything they started", async () => {
    const running = [processOf(200), ofOther(401), processOf(402, { parent: 200, group: 200 })];
    leaveOtherJob(job);
    leaveFolder(job, "starting", { spawned: "33cc-starting" });
    const starting = [processOf(500, { marks: ["33cc-starting"] })];
    job.machine = [...running, ...starting, marked(301)];

    expect(await endAll()).toEqual([ended(job.dir, MARK, 1)]);

    expect(job.machine).toEqual([...running, ...starting]);
    expect(table.killGroup).not.toHaveBeenCalled();
  });

  it("is a process of no job and one of a job of another root, whatever mark it carries", async () => {
    const others = [processOf(400), ofOther(401), processOf(402, { parent: 401, marks: [OTHER] })];
    job.machine = [...others, marked(301)];
    expect(await endAll()).toEqual([ended(job.dir, MARK, 1)]);
    expect(job.machine).toEqual(others);
  });

  it("is a job that was taken for lost and names itself before its folder is acted on", async () => {
    job.loseBeforeItNamedItself();
    job.machine = [marked(LEADER), marked(301, { parent: LEADER })];
    looks.listMarkedProcesses.mockImplementationOnce(async () => {
      writeWhole(job.inFolder("job.json"), record(LEADER));
      return [marked(301, { parent: LEADER })];
    });
    expect(await endAll()).toEqual([]);
    expect(job.pidsLeft()).toEqual([LEADER, 301]);
  });

  it("is a job that starts in the folder right after the folder was asked about", async () => {
    job.machine = [marked(301)];
    const next = [processOf(500), processOf(501, { parent: 500, marks: ["77dd-second"] })];
    table.startOf.mockImplementationOnce(async () => {
      job.startAgainInFolder("77dd-second", 500);
      job.machine = next;
    });
    expect(await endAll()).toEqual([]);
    expect(job.machine).toEqual(next);
  });

  it.each([
    { state: "runs", files: { spawned: OTHER, "job.json": record(200) } },
    { state: "is starting", files: { spawned: OTHER } },
  ])("is a job that $state though a job that is over started it, and that is told", async ({ files }) => {
    leaveFolder(job, "other", files);
    const inside = [ofOther(200, { marks: [MARK, OTHER] }), marked(301)];
    job.machine = inside;
    const why = "Error: It started a job that is still under way, so nothing that it left was ended.";
    expect(await endAll()).toEqual([failed(job.dir, why)]);
    expect(job.machine).toEqual(inside);

    job.takeAway(200);
    utimesSync(join(job.root, "other", "spawned"), LONG_AGO, LONG_AGO);
    expect(await endAll()).toEqual([ended(job.dir, MARK, 1)]);
  });
});

describe("a job whose processes cannot be ended", () => {
  it("does not keep the others from being ended, is told with why, and is tried again", async () => {
    const other = leaveOtherJob(job, "another");
    writeWhole(job.inFolder("endings.json"), [
      { start: "an earlier start", processes: [record(300)], isComplete: true },
    ]);
    job.machine = [marked(301), ofOther(401)];
    table.kill.mockImplementation((pid) => pid === 301 || job.takeAway(pid));
    const why = `Error: Processes of the job in ${job.dir} may be left. The last ones known: 301. Error: They do not end.`;
    const answered = await endAll();
    expect(answered).toHaveLength(3);
    expect(answered).toEqual(
      expect.arrayContaining([
        ended(other, OTHER, 1),
        ended(job.dir, "an earlier start", 1),
        failed(job.dir, why),
      ]),
    );
    expect(job.pidsLeft()).toEqual([301]);

    table.kill.mockImplementation((pid) => job.takeAway(pid));
    expect(await endAll()).toEqual(
      expect.arrayContaining([
        ended(other, OTHER, 1),
        ended(job.dir, "an earlier start", 1),
        ended(job.dir, MARK, 1),
      ]),
    );
  });

  it.each(["endings.json", "processes.json", "result.json"])(
    "does not keep the others from being ended when its %s cannot be read",
    async (file) => {
      mkdirSync(job.inFolder(file));
      const other = leaveOtherJob(job);
      job.machine = [marked(301), ofOther(401)];
      const unread = failed(job.dir, expect.stringContaining("EISDIR"));
      expect(await endAll()).toEqual([ended(other, OTHER, 1), unread]);
      expect(job.pidsLeft()).toEqual([301]);

      rmSync(job.inFolder(file), { recursive: true });
      expect(await endAll()).toEqual(
        expect.arrayContaining([ended(other, OTHER, 1), ended(job.dir, MARK, 1)]),
      );
    },
  );

  it("does not keep the others from being ended when it is running and its list cannot be read", async () => {
    mkdirSync(job.inFolder("processes.json"));
    const other = leaveOtherJob(job);
    job.machine = [processOf(LEADER), ofOther(401)];
    expect(await endAll()).toEqual([
      ended(other, OTHER, 1),
      failed(job.dir, expect.stringContaining("EISDIR")),
    ]);
    expect(job.pidsLeft()).toEqual([LEADER]);
  });

  it.each(["stream", "stream/run"])("does not keep the others when %s may not be opened", async (name) => {
    leaveFolder(job, "stream/run", { spawned: MARK, "job.json": record(LEADER) });
    const other = leaveOtherJob(job, "other-stream/run");
    job.machine = [marked(301), ofOther(401)];
    const locked = join(job.root, name);
    chmodSync(locked, 0o000);
    try {
      expect(await endAll(2)).toEqual([
        ended(other, OTHER, 1),
        failed(locked, expect.stringContaining("EACCES")),
      ]);
    } finally {
      chmodSync(locked, 0o700);
    }
    expect(job.pidsLeft()).toEqual([301]);
  });
});
