import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  listLivingProcesses,
  listLivingProcessesAndBlock,
  listMarkedProcesses,
} from "../machine-processes.ts";

const { execFile, spawnSync } = vi.hoisted(() => ({ execFile: vi.fn(), spawnSync: vi.fn() }));

vi.mock("node:fs", async (actual) => ({
  ...(await actual<object>()),
  existsSync: () => false,
}));

vi.mock("node:child_process", async (actual) => ({
  ...(await actual<object>()),
  execFile,
  spawnSync,
}));

const PLAIN = ["-A", "-o", "pid=,ppid=,pgid=,stat=,lstart="];
const WITH_ARGUMENTS = ["-A", "-ww", "-o", "pid=,ppid=,pgid=,stat=,lstart=,command="];
const WITH_ENVIRONMENT = ["-E", ...WITH_ARGUMENTS];
const OPTIONS = {
  env: expect.objectContaining({ LC_ALL: "C" }),
  timeout: 5_000,
  maxBuffer: 268_435_456,
  encoding: "utf8",
};

const STARTED = "Thu Dec 24 10:00:00 2026";
const rowOf = (pid: number, command = "") => ` ${pid}  4100  4200 S    ${STARTED}    ${command}\n`;
const processOf = (pid: number) => ({ pid, parent: 4100, group: 4200, startedAt: STARTED });

type Answer = (error: Error | null, rows: string) => void;

function answerNextPsWith(pid: number, error: Error | null, rows: string): void {
  execFile.mockImplementationOnce((_program: string, _args: string[], _options: object, answer: Answer) => {
    setImmediate(() => answer(error, rows));
    return { pid };
  });
}

function answerNextBlockingPsWith(ended: object): void {
  spawnSync.mockReturnValueOnce(ended);
}

beforeEach(() => {
  execFile.mockReset();
  spawnSync.mockReset();
});

describe("the processes of a machine that keeps no /proc", () => {
  it("are what ps lists, without that ps, asked by its whole path for no environment", async () => {
    answerNextPsWith(4300, null, rowOf(4242) + rowOf(4300));
    expect(await listLivingProcesses()).toEqual([processOf(4242)]);
    expect(execFile).toHaveBeenCalledExactlyOnceWith("/bin/ps", PLAIN, OPTIONS, expect.any(Function));
  });

  it("are the same for a process that waits for them with everything else held up", () => {
    answerNextBlockingPsWith({ pid: 4300, status: 0, stdout: rowOf(4242) + rowOf(4300), stderr: "" });
    expect(listLivingProcessesAndBlock()).toEqual([processOf(4242)]);
    expect(spawnSync).toHaveBeenCalledExactlyOnceWith("/bin/ps", PLAIN, OPTIONS);
  });

  it("have the marks that ps shows only when it is asked for the environment too", async () => {
    answerNextPsWith(4300, null, rowOf(4242, "node") + rowOf(4300, "/bin/ps -A"));
    answerNextPsWith(4301, null, rowOf(4242, "node BOROS_JOB_MARKS=5f0c") + rowOf(4301, "/bin/ps -E"));
    expect(await listMarkedProcesses()).toEqual([{ ...processOf(4242), marks: ["5f0c"] }]);
    expect(execFile.mock.calls.map((call) => call.slice(0, -1))).toEqual([
      ["/bin/ps", WITH_ARGUMENTS, OPTIONS],
      ["/bin/ps", WITH_ENVIRONMENT, OPTIONS],
    ]);
  });
});

describe("a system that refuses to list its processes", () => {
  const refused = "The processes of the machine could not be listed: ";

  it("fails whoever asks, with what the system said", async () => {
    answerNextPsWith(4300, new Error("spawn /bin/ps EPERM"), "");
    await expect(listLivingProcesses()).rejects.toThrow(new Error(`${refused}spawn /bin/ps EPERM`));
  });

  it.each([
    { how: "does not start ps", ended: { status: null, error: new Error("spawnSync /bin/ps EPERM") } },
    { how: "lets ps fail", ended: { status: 1, stderr: "ps: not permitted" } },
  ])("fails who holds everything else up when it $how", ({ ended }) => {
    answerNextBlockingPsWith({ pid: 0, stdout: rowOf(4242), ...ended });
    const said = ended.error?.message ?? ended.stderr;
    expect(() => listLivingProcessesAndBlock()).toThrow(new Error(`${refused}${said}`));
  });

  it("is never quoted from the list that holds the environment", async () => {
    answerNextPsWith(4300, null, rowOf(4242, "node"));
    answerNextPsWith(4301, new Error("stdout maxBuffer length exceeded"), rowOf(4242, "node SECRET=hush"));
    const failure = await listMarkedProcesses().catch((error: unknown) => error);
    expect(failure).toEqual(new Error(`${refused}stdout maxBuffer length exceeded`));
    expect(JSON.stringify(Object.entries(Object(failure)))).not.toContain("hush");
  });
});
