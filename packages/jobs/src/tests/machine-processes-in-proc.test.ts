import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  listLivingProcesses,
  listLivingProcessesAndBlock,
  listMarkedProcesses,
} from "../machine-processes.ts";
import { NoAnswerAboutProcesses } from "../no-answer.ts";
import { startOf } from "../process-table.ts";

const { files, failures, folders } = vi.hoisted(() => ({
  files: new Map<string, string>(),
  folders: { proc: ["1"], failure: "" },
  failures: new Map<string, string>(),
}));

vi.mock("node:fs", async (actual) => ({
  ...(await actual<object>()),
  existsSync: (path: string) => path === "/proc/self/stat",
  readdirSync: (path: string) => {
    if (folders.failure !== "") throw new Error(folders.failure);
    return path === "/proc" ? folders.proc : [];
  },
  readFileSync: (path: string, encoding: string) => {
    const text = files.get(path);
    if (text === undefined || encoding !== "utf8") {
      throw Object.assign(new Error(`cannot read ${path}`), { code: failures.get(path) ?? "EIO" });
    }
    return text;
  },
}));

const statOf = (pid: number, parent: number, start: number, state = "S") =>
  `${pid} (node) ${state} ${parent} ${pid} ${pid} 0 -1 4194560 2000 0 0 0 10 5 0 0 20 0 11 0 ${start} 123456789 2048`;

const FIRST = { pid: 1, parent: 0, group: 1, startedAt: "tick 3" };
const MINE = { pid: 4242, parent: 1, group: 4242, startedAt: "tick 500" };
const OTHER = { pid: 4243, parent: 4242, group: 4243, startedAt: "tick 600" };

beforeEach(() => {
  failures.clear();
  folders.proc = ["1", "4242", "4243", "self", "uptime", "x4244", "4245x"];
  folders.failure = "";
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

  it.each([
    { ofStat: "ENOENT", ofEnviron: "ENOENT" },
    { ofStat: "ESRCH", ofEnviron: "ESRCH" },
    { ofStat: "ENOENT", ofEnviron: "EACCES" },
    { ofStat: "ENOENT", ofEnviron: "EPERM" },
  ])(
    "are listed without the one that ended meanwhile, for $ofStat, and without the marks that may not be read, for $ofEnviron",
    async ({ ofStat, ofEnviron }) => {
      failToRead("/proc/4242/environ", ofEnviron);
      failToRead("/proc/4243/stat", ofStat);
      expect(await listMarkedProcesses()).toEqual([
        { ...FIRST, marks: [] },
        { ...MINE, marks: [] },
      ]);
    },
  );

  it.each(["EMFILE", "EACCES", "EPERM"])(
    "fail to be listed when one cannot be read for another reason, instead of passing for ended, for %s",
    async (code) => {
      failToRead("/proc/4243/stat", code);
      const noAnswer = new NoAnswerAboutProcesses("Error: cannot read /proc/4243/stat");
      await expect(listLivingProcesses()).rejects.toThrow(noAnswer);
      expect(() => listLivingProcessesAndBlock()).toThrow(noAnswer);
    },
  );

  it("are not known, and never none, when the folder of the system holds none or cannot be read", async () => {
    folders.proc = ["self", "uptime"];
    const holdsNone = new NoAnswerAboutProcesses("the list holds no process");
    await expect(listLivingProcesses()).rejects.toThrow(holdsNone);
    await expect(listMarkedProcesses()).rejects.toThrow(holdsNone);
    folders.failure = "EMFILE: /proc";
    await expect(listLivingProcesses()).rejects.toThrow(new NoAnswerAboutProcesses("Error: EMFILE: /proc"));
  });

  it("are listed without one that ended and was not collected yet", async () => {
    files.set("/proc/4243/stat", statOf(4243, 4242, 600, "Z"));
    expect(await listLivingProcesses()).toEqual([FIRST, MINE]);
  });

  it("are listed without reading an environment when no mark is asked for", async () => {
    for (const pid of [1, 4242, 4243]) failToRead(`/proc/${pid}/environ`, "EMFILE");
    expect(await listLivingProcesses()).toEqual([FIRST, MINE, OTHER]);
    expect(listLivingProcessesAndBlock()).toEqual([FIRST, MINE, OTHER]);
    await expect(listMarkedProcesses()).rejects.toThrow(
      new NoAnswerAboutProcesses("Error: cannot read /proc/1/environ"),
    );
  });
});

describe("one look at a process of a machine that keeps a /proc", () => {
  it("tells the start of one that is there", async () => {
    expect(await startOf(4242)).toBe("tick 500");
  });

  it.each(["ENOENT", "ESRCH"])("tells that it is gone when its file is not there, for %s", async (code) => {
    failToRead("/proc/4242/stat", code);
    expect(await startOf(4242)).toBeUndefined();
  });

  it("tells that it is gone when it ended and was not collected yet", async () => {
    files.set("/proc/4242/stat", statOf(4242, 1, 500, "Z"));
    expect(await startOf(4242)).toBeUndefined();
  });

  it.each(["EACCES", "EPERM", "EMFILE", "EIO"])(
    "is no answer when its file cannot be read for another reason, for %s",
    async (code) => {
      failToRead("/proc/4242/stat", code);
      await expect(startOf(4242)).rejects.toThrow(
        new NoAnswerAboutProcesses("Error: cannot read /proc/4242/stat"),
      );
    },
  );

  it.each(["", "4242 (node) S 1 4242", statOf(4242, 1, 500).replace(")", "")])(
    "is no answer when its file does not hold what the system writes in it: %j",
    async (text) => {
      files.set("/proc/4242/stat", text);
      await expect(startOf(4242)).rejects.toThrow(
        new NoAnswerAboutProcesses("the system does not say when process 4242 started"),
      );
    },
  );
});
