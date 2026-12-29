import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { JOB_FILE, SPAWNED_FILE } from "../constants.ts";
import { writeWhole } from "../job-files.ts";
import { livingProcessesOfJob, processesStartedByLeader } from "../job-processes.ts";
import type { LivingProcess, MarkedProcess } from "../process-rows.ts";

const listMarkedProcesses = vi.hoisted(() => vi.fn());

vi.mock("../machine-processes.ts", async (actual) => ({
  ...(await actual<object>()),
  listMarkedProcesses,
}));

const startOfNumber = (pid: number) => `tick ${pid}`;

const living = (pid: number, parent: number, group: number): LivingProcess => ({
  pid,
  parent,
  group,
  startedAt: startOfNumber(pid),
});

const record = (pid: number) => ({ pid, startedAt: startOfNumber(pid) });

const FIRST = living(1, 0, 1);
const LEADER = living(100, 1, 100);

const pidsOf = (processes: readonly { pid: number }[]) => processes.map(({ pid }) => pid);

describe("the list that the leader of a job keeps", () => {
  const listed = (machine: readonly LivingProcess[], before: readonly number[] = []) =>
    pidsOf(processesStartedByLeader(machine, record(100), before.map(record)));

  it("holds what the leader started, each as its number and its start, and not the leader", () => {
    const machine = [FIRST, LEADER, living(101, 100, 100), living(102, 100, 102)];
    expect(processesStartedByLeader(machine, record(100), [])).toEqual([record(101), record(102)]);
  });

  it("holds the children of its children, however deep", () => {
    const machine = [FIRST, living(104, 103, 104), living(103, 102, 103), living(102, 100, 102), LEADER];
    expect(listed(machine)).toEqual([104, 103, 102]);
  });

  it("holds what is in the group of the leader, or of one on it, when its parent is gone", () => {
    const machine = [FIRST, LEADER, living(101, 1, 100), living(102, 100, 102), living(103, 1, 102)];
    expect(listed(machine)).toEqual([101, 102, 103]);
  });

  it("goes on holding one that left its group and lost its parent, with what that one starts", () => {
    const machine = [FIRST, LEADER, living(105, 1, 105), living(106, 105, 106), living(107, 1, 105)];
    expect(listed(machine)).toEqual([]);
    expect(listed(machine, [105])).toEqual([105, 106, 107]);
  });

  it("drops one that ended, and one whose number was given again to another program", () => {
    const again = { ...living(105, 1, 105), startedAt: "tick 9999" };
    expect(listed([FIRST, LEADER, again, living(106, 105, 105)], [104, 105])).toEqual([]);
  });

  it("holds nothing of the rest of the machine", () => {
    expect(listed([FIRST, LEADER, living(200, 1, 200), living(201, 200, 200)])).toEqual([]);
  });
});

describe("the living processes of the job of a folder", () => {
  const MARK = "5f0c-mine";
  let dir = "";
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "boros-job-processes-"));
    writeWhole(join(dir, SPAWNED_FILE), MARK);
    writeWhole(join(dir, JOB_FILE), record(100));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const leaveList = (pids: readonly number[]) => writeWhole(join(dir, "processes.json"), pids.map(record));

  const marked = (one: LivingProcess, ...marks: string[]): MarkedProcess => ({ ...one, marks });

  const answered = (...machine: MarkedProcess[]) => {
    listMarkedProcesses.mockResolvedValueOnce(machine);
    return livingProcessesOfJob(dir);
  };

  it("are the ones that carry its mark, alone or among others, each as its number and its start", async () => {
    const machine = [
      marked(FIRST),
      marked(living(301, 1, 301), MARK),
      marked(living(302, 1, 302), "11aa-outer", MARK, "22bb-inner"),
      marked(living(303, 1, 303), "11aa-outer"),
      marked(living(304, 1, 304), `${MARK}0`),
    ];
    expect(await answered(...machine)).toEqual([record(301), record(302)]);
  });

  it("are the ones on its list too, unless the number was given again to another program", async () => {
    leaveList([301, 302, 303]);
    const again = { ...living(302, 1, 302), startedAt: "tick 9999" };
    expect(await answered(marked(FIRST), marked(living(301, 1, 301)), marked(again))).toEqual([record(301)]);
  });

  it("are what these started too, however deep, and not what only shares a group with them", async () => {
    leaveList([301]);
    const machine = [
      marked(FIRST),
      marked(living(301, 1, 301)),
      marked(living(302, 301, 302)),
      marked(living(303, 302, 303)),
      marked(living(304, 1, 301)),
    ];
    expect(pidsOf(await answered(...machine))).toEqual([301, 302, 303]);
  });

  it("are never the leader, and still what the leader started, whatever the system shows of it", async () => {
    const child = marked(living(101, 100, 100));
    expect(await answered(marked(FIRST), marked(LEADER, MARK), child)).toEqual([record(101)]);
    expect(await answered(marked(FIRST), marked(LEADER), child)).toEqual([record(101)]);
  });

  it("are never the process that asks, and still what it started", async () => {
    const asking = marked(living(process.pid, 1, process.pid), MARK);
    const started = marked(living(process.pid + 1, process.pid, process.pid));
    expect(await answered(marked(FIRST), asking, started)).toEqual([record(process.pid + 1)]);
  });

  it("are known without a record and without a list, as in a folder of an older boros", async () => {
    rmSync(join(dir, JOB_FILE));
    expect(await answered(marked(FIRST), marked(living(301, 1, 301), MARK))).toEqual([record(301)]);
  });

  it("are none in a folder that is not there", async () => {
    rmSync(dir, { recursive: true });
    expect(await answered(marked(FIRST), marked(living(301, 1, 301), MARK))).toEqual([]);
  });

  it("fail to be answered when the list is there and is not one", async () => {
    writeFileSync(join(dir, "processes.json"), '["301"]');
    await expect(answered(marked(FIRST))).rejects.toThrow();
  });
});
