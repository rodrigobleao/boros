import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LeaderLooks } from "../leader-looks.ts";

const { listLivingProcesses, listLivingProcessesAndBlock } = vi.hoisted(() => ({
  listLivingProcesses: vi.fn(),
  listLivingProcessesAndBlock: vi.fn(),
}));

vi.mock("../machine-processes.ts", async (actual) => ({
  ...(await actual<object>()),
  listLivingProcesses,
  listLivingProcessesAndBlock,
}));

const INTERVAL_MS = 2_000;

const processOf = (pid: number, parent: number) => ({ pid, parent, group: pid, startedAt: `tick ${pid}` });
const record = (pid: number) => ({ pid, startedAt: `tick ${pid}` });
const LEADER = processOf(100, 1);

const refusal = (why: string) =>
  `boros did not see every process of this job, and looks again: Error: ${why}\n`;

let dir = "";
let list = "";
let told: string[] = [];
let looks = new LeaderLooks(dir, LEADER, () => {});

beforeEach(() => {
  vi.useFakeTimers();
  listLivingProcesses.mockReset();
  listLivingProcessesAndBlock.mockReset();
  dir = mkdtempSync(join(tmpdir(), "boros-leader-looks-"));
  list = join(dir, "processes.json");
  told = [];
  looks = new LeaderLooks(dir, record(100), (text) => told.push(text));
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(dir, { recursive: true, force: true });
});

const written = () => JSON.parse(readFileSync(list, "utf8"));

const seeNext = (...pids: number[]) =>
  listLivingProcesses.mockResolvedValueOnce([LEADER, ...pids.map((pid) => processOf(pid, 100))]);

describe("the looks of the leader of a job", () => {
  it("come at each interval, one after the other, and write down what they see", async () => {
    seeNext(101);
    seeNext(101, 102);
    looks.lookAtEachInterval();

    await vi.advanceTimersByTimeAsync(INTERVAL_MS - 1);
    expect(listLivingProcesses).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(written()).toEqual([record(101)]);
    await vi.advanceTimersByTimeAsync(INTERVAL_MS);
    expect(written()).toEqual([record(101), record(102)]);
    expect(told).toEqual([]);
  });

  it("remember what lost its parent since the look before", async () => {
    seeNext(101);
    listLivingProcesses.mockResolvedValueOnce([LEADER, processOf(101, 1), processOf(103, 101)]);
    looks.lookAtEachInterval();
    await vi.advanceTimersByTimeAsync(2 * INTERVAL_MS);
    expect(written()).toEqual([record(101), record(103)]);
  });

  it("write the list only when it changed, and no list while the job started nothing", async () => {
    looks.lookAtEachInterval();
    seeNext();
    await vi.advanceTimersByTimeAsync(INTERVAL_MS);
    expect(existsSync(list)).toBe(false);

    seeNext(101);
    await vi.advanceTimersByTimeAsync(INTERVAL_MS);
    const first = statSync(list).ino;
    seeNext(101);
    await vi.advanceTimersByTimeAsync(INTERVAL_MS);
    expect(statSync(list).ino).toBe(first);

    seeNext();
    await vi.advanceTimersByTimeAsync(INTERVAL_MS);
    expect(written()).toEqual([]);
  });

  it("take one more look at once when asked, before anything else goes on", () => {
    listLivingProcessesAndBlock.mockReturnValueOnce([LEADER, processOf(101, 100)]);
    looks.lookAndBlock();
    expect(written()).toEqual([record(101)]);
  });
});

describe("a look that fails", () => {
  const failNext = (why: string) => listLivingProcesses.mockRejectedValueOnce(new Error(why));

  it("is told, and the next one looks again", async () => {
    failNext("ps is not there");
    seeNext(101);
    looks.lookAtEachInterval();
    await vi.advanceTimersByTimeAsync(INTERVAL_MS);
    expect(told).toEqual([refusal("ps is not there")]);
    await vi.advanceTimersByTimeAsync(INTERVAL_MS);
    expect(written()).toEqual([record(101)]);
  });

  it("leaves the list as it was, and what is on it known to the next look", async () => {
    seeNext(101);
    failNext("the list holds no process");
    listLivingProcesses.mockResolvedValueOnce([LEADER, processOf(101, 1), processOf(103, 101)]);
    looks.lookAtEachInterval();
    await vi.advanceTimersByTimeAsync(2 * INTERVAL_MS);
    expect(told).toEqual([refusal("the list holds no process")]);
    expect(written()).toEqual([record(101)]);
    await vi.advanceTimersByTimeAsync(INTERVAL_MS);
    expect(written()).toEqual([record(101), record(103)]);
  });

  it("is told once while the looks go on failing the same way, and again after one that worked", async () => {
    failNext("no list");
    failNext("no list");
    failNext("too slow");
    seeNext(101);
    failNext("too slow");
    looks.lookAtEachInterval();
    await vi.advanceTimersByTimeAsync(5 * INTERVAL_MS);
    expect(told).toEqual([refusal("no list"), refusal("too slow"), refusal("too slow")]);
  });

  it("is told and ends nothing when it is the last one", () => {
    listLivingProcessesAndBlock.mockImplementationOnce(() => {
      throw new Error("ps is not there");
    });
    looks.lookAndBlock();
    expect(told).toEqual([refusal("ps is not there")]);
  });

  it("writes the list down with the next look when the disk refused it", async () => {
    mkdirSync(list);
    seeNext(101);
    seeNext(101);
    looks.lookAtEachInterval();
    await vi.advanceTimersByTimeAsync(INTERVAL_MS);
    expect(told).toHaveLength(1);
    rmSync(list, { recursive: true });
    await vi.advanceTimersByTimeAsync(INTERVAL_MS);
    expect(written()).toEqual([record(101)]);
  });

  it("ends nothing when it cannot even be told, and does not count as told", async () => {
    let full = false;
    const onFullDisk = new LeaderLooks(dir, LEADER, (text) => {
      if (full) throw new Error("the disk is full");
      told.push(text);
    });
    failNext("no list");
    failNext("too slow");
    failNext("no list");
    onFullDisk.lookAtEachInterval();
    await vi.advanceTimersByTimeAsync(INTERVAL_MS);
    full = true;
    await vi.advanceTimersByTimeAsync(INTERVAL_MS);
    full = false;
    await vi.advanceTimersByTimeAsync(INTERVAL_MS);
    expect(told).toEqual([refusal("no list"), refusal("no list")]);
  });
});
