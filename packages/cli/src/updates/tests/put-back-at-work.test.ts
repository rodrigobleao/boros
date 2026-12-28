import { rmSync } from "node:fs";
import { join } from "node:path";
import type { CommitId } from "@boros/kernel";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EXIT_OK, LOCK_FILE } from "../../constants.ts";
import { EXIT_TIMEOUT_MS } from "../../installation/stop.ts";
import { waitOnTheClockUntil } from "../../testing/clock-wait.ts";
import { type PutBackBench, preparePutBackIn } from "../../testing/put-backs.ts";
import { openUpdateBench, type UpdateBench } from "../../testing/update-bench.ts";
import { commitOf } from "../commit.ts";

const TOLD = { pid: 4_000_001, startedAt: "earlier" };
const NOW_MS = 1_000_000;

const processes = vi.hoisted(
  (): { starts: Map<number, string>; timesAsked: number; failing: Error | undefined } => ({
    starts: new Map(),
    timesAsked: 0,
    failing: undefined,
  }),
);
vi.mock("@boros/jobs", async (actual) => ({
  ...(await actual<object>()),
  startOf: (pid: number) => {
    processes.timesAsked += 1;
    if (processes.failing) return Promise.reject(processes.failing);
    return Promise.resolve(processes.starts.get(pid));
  },
}));

let bench: UpdateBench;
let putBacks: PutBackBench;
let taken: CommitId;
let signals: string[];
let onSignal: (signal: string) => void;
beforeEach(async () => {
  bench = await openUpdateBench();
  putBacks = preparePutBackIn(bench);
  taken = await putBacks.moveRuntime("new\n");
  processes.failing = undefined;
  processes.starts.clear();
  processes.starts.set(TOLD.pid, TOLD.startedAt);
  putBacks.writeLockOf(TOLD);
  signals = [];
  onSignal = () => {};
  const killProcess = process.kill.bind(process);
  vi.spyOn(process, "kill").mockImplementation((pid, signal) => {
    if (pid < TOLD.pid) return killProcess(pid, signal);
    signals.push(`${signal} to ${pid} at ${commitOf(bench.runtime.folder)}`);
    onSignal(String(signal));
    return true;
  });
  vi.useFakeTimers({ toFake: ["Date"], now: NOW_MS });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  bench.remove();
});

function endBorosAtWork(): void {
  processes.starts.delete(TOLD.pid);
  rmSync(join(putBacks.given.dataDir, LOCK_FILE));
}

async function waitUntilAskedAgain(): Promise<void> {
  const { timesAsked } = processes;
  await waitOnTheClockUntil(() => processes.timesAsked > timesAsked + 1);
}

function passTimeToEnd(): void {
  vi.setSystemTime(NOW_MS + EXIT_TIMEOUT_MS + 1);
}

function signalled(signal: string): string {
  return `${signal} to ${TOLD.pid} at ${bench.running}`;
}

describe("the boros at work when the runtime is put back", () => {
  it("is told to end once the previous version is in place, and is waited for", async () => {
    let ended = false;
    const puttingBack = putBacks.putBack().finally(() => {
      ended = true;
    });
    await waitOnTheClockUntil(() => signals.length > 0);
    await waitUntilAskedAgain();
    expect(ended).toBe(false);

    endBorosAtWork();

    expect(await puttingBack).toBe(EXIT_OK);
    expect(signals).toEqual([signalled("SIGTERM")]);
  });

  it.each([
    ["another process", { pid: TOLD.pid + 1, startedAt: TOLD.startedAt }],
    ["a process that was given its id", { pid: TOLD.pid, startedAt: "later" }],
  ])(
    "is told from the one that takes the lock right after it, which is left alone: %s",
    async (_who, next) => {
      onSignal = () => {
        processes.starts.delete(TOLD.pid);
        processes.starts.set(next.pid, next.startedAt);
        putBacks.writeLockOf(next);
      };

      expect(await putBacks.putBack()).toBe(EXIT_OK);

      expect(signals).toEqual([signalled("SIGTERM")]);
    },
  );

  it("is killed when it has not ended in the time that boros stop gives, and not before", async () => {
    const puttingBack = putBacks.putBack();
    await waitOnTheClockUntil(() => signals.length > 0);
    vi.setSystemTime(NOW_MS + EXIT_TIMEOUT_MS);
    await waitUntilAskedAgain();
    expect(signals).toEqual([signalled("SIGTERM")]);

    onSignal = endBorosAtWork;
    passTimeToEnd();

    expect(await puttingBack).toBe(EXIT_OK);
    expect(signals).toEqual([signalled("SIGTERM"), signalled("SIGKILL")]);
  });

  it.each(["SIGTERM", "SIGKILL"])("may have ended by itself just before it is sent %s", async (last) => {
    onSignal = (signal) => {
      queueMicrotask(passTimeToEnd);
      if (signal !== last) return;
      endBorosAtWork();
      throw Object.assign(new Error("kill ESRCH"), { code: "ESRCH" });
    };

    expect(await putBacks.putBack()).toBe(EXIT_OK);
    expect(signals.at(-1)).toBe(signalled(last));
  });
});

describe("a boros at work that is not seen to end after the runtime was put back", () => {
  async function expectUnendedBorosToBeNamed(why: string): Promise<void> {
    const { runtime, running } = bench;

    await expect(putBacks.putBack()).rejects.toThrow(
      new Error(
        `the previous version was put back, but the boros at work, process 4000001, was not seen to end: ${why}; ` +
          `it runs commit ${taken.slice(0, 10)} until it ends, so end it by hand`,
      ),
    );

    expect(commitOf(runtime.folder)).toBe(running);
    expect(commitOf(putBacks.discarded)).toBe(taken);
    expect(putBacks.said).toEqual([
      `commit ${running.slice(0, 10)} runs from now on, in ${runtime.folder}`,
      `commit ${taken.slice(0, 10)} was given up: it is not tried again, while a newer commit of the trunk is`,
      "the service starts boros again by itself: a boros that was started by hand has to be started again by hand",
    ]);
  }

  it.each(["SIGTERM", "SIGKILL"])("is named when the system refuses to send it %s", async (refused) => {
    onSignal = (signal) => {
      queueMicrotask(passTimeToEnd);
      if (signal === refused) throw Object.assign(new Error("kill EPERM"), { code: "EPERM" });
    };

    await expectUnendedBorosToBeNamed("kill EPERM");
  });

  it("is named when it cannot be known whether it ended", async () => {
    onSignal = () => {
      processes.failing = new Error("The processes cannot be listed.");
    };

    await expectUnendedBorosToBeNamed("The processes cannot be listed.");
  });

  it("is not told again by a second put-back, which says that the previous version is in place already", async () => {
    onSignal = () => {
      throw Object.assign(new Error("kill EPERM"), { code: "EPERM" });
    };
    await expect(putBacks.putBack()).rejects.toThrow("the previous version was put back");

    await expect(putBacks.putBack()).rejects.toThrow(
      new Error(
        `nothing was put back: ${bench.runtime.folder} is at commit ${bench.running.slice(0, 10)} already, the one that the last recorded move left`,
      ),
    );

    expect(signals).toEqual([signalled("SIGTERM")]);
  });
});
