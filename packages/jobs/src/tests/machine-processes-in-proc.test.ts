import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  listLivingProcesses,
  listLivingProcessesAndBlock,
  listMarkedProcesses,
} from "../machine-processes.ts";

const { files, failures } = vi.hoisted(() => ({
  files: new Map<string, string>(),
  failures: new Map<string, string>(),
}));

vi.mock("node:fs", async (actual) => ({
  ...(await actual<object>()),
  existsSync: (path: string) => path === "/proc/self/stat",
  readdirSync: (path: string) =>
    path === "/proc" ? ["1", "4242", "4243", "self", "uptime", "x4244", "4245x"] : [],
  readFileSync: (path: string, encoding: string) => {
    const text = files.get(path);
    if (text === undefined || encoding !== "utf8") {
      throw Object.assign(new Error(`cannot read ${path}`), { code: failures.get(path) ?? "EIO" });
    }
    return text;
  },
}));

const statOf = (pid: number, parent: number, start: number) =>
  `${pid} (node) S ${parent} ${pid} ${pid} 0 -1 4194560 2000 0 0 0 10 5 0 0 20 0 11 0 ${start} 123456789 2048`;

const FIRST = { pid: 1, parent: 0, group: 1, startedAt: "tick 3" };
const MINE = { pid: 4242, parent: 1, group: 4242, startedAt: "tick 500" };
const OTHER = { pid: 4243, parent: 4242, group: 4243, startedAt: "tick 600" };

beforeEach(() => {
  failures.clear();
  files.clear();
  files.set("/proc/1/stat", statOf(1, 0, 3));
  files.set("/proc/1/environ", "");
  files.set("/proc/4242/stat", statOf(4242, 1, 500));
  files.set("/proc/4242/environ", "SECRET=hush\0BOROS_JOB_MARKS=11aa,5f0c\0");
  files.set("/proc/4243/stat", statOf(4243, 4242, 600));
  files.set("/proc/4243/environ", "PATH=/usr/bin\0");
});

function failToRead(path: string, code: string): void {
  files.delete(path);
  failures.set(path, code);
}

describe("the processes of a machine that keeps a /proc", () => {
  it("are the ones it has a numbered folder for, each with its marks when they are asked for", async () => {
    expect(await listLivingProcesses()).toEqual([FIRST, MINE, OTHER]);
    expect(listLivingProcessesAndBlock()).toEqual([FIRST, MINE, OTHER]);
    expect(await listMarkedProcesses()).toEqual([
      { ...FIRST, marks: [] },
      { ...MINE, marks: ["11aa", "5f0c"] },
      { ...OTHER, marks: [] },
    ]);
  });

  it.each(["ENOENT", "ESRCH", "EACCES", "EPERM"])(
    "are listed without the one that ended meanwhile, and without the marks that may not be read, for %s",
    async (code) => {
      failToRead("/proc/4242/environ", code);
      failToRead("/proc/4243/stat", code);
      expect(await listMarkedProcesses()).toEqual([
        { ...FIRST, marks: [] },
        { ...MINE, marks: [] },
      ]);
    },
  );

  it("fail to be listed when one cannot be read for another reason, instead of passing for ended", async () => {
    failToRead("/proc/4243/stat", "EMFILE");
    await expect(listLivingProcesses()).rejects.toMatchObject({ code: "EMFILE" });
    expect(() => listLivingProcessesAndBlock()).toThrow("cannot read /proc/4243/stat");
  });

  it("are listed without reading an environment when no mark is asked for", async () => {
    for (const pid of [1, 4242, 4243]) failToRead(`/proc/${pid}/environ`, "EMFILE");
    expect(await listLivingProcesses()).toEqual([FIRST, MINE, OTHER]);
    expect(listLivingProcessesAndBlock()).toEqual([FIRST, MINE, OTHER]);
    await expect(listMarkedProcesses()).rejects.toMatchObject({ code: "EMFILE" });
  });
});
