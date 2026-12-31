import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { markStopped, startJob, stopJob, waitForJob } from "../control.ts";
import { type ExecSpec, nodeJob, runCommand } from "../exec.ts";
import { recordOf, stopMarkOf } from "../job-files.ts";
import { startOf } from "../process-table.ts";
import { inspectJob } from "../where-job-is.ts";

const root = mkdtempSync(join(tmpdir(), "boros-stop-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

let folders = 0;
const newFolder = () => join(root, `job-${++folders}`);

const script = (source: string): ExecSpec => ({
  program: process.execPath,
  args: ["-e", source],
  cwd: root,
  env: { PATH: process.env["PATH"] ?? "" },
  timeoutMs: 60_000,
});

/** Starts a process that sleeps for a minute, writes its id in a file, and waits. */
const withSleeper = (pidFile: string) => `
  const child = require("node:child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" });
  require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(child.pid));
  setTimeout(() => {}, 60000);
`;

async function pidIn(file: string): Promise<number> {
  for (;;) {
    try {
      const pid = Number(readFileSync(file, "utf8"));
      if (pid > 0) return pid;
    } catch {
      // Not written yet.
    }
    await sleep(50);
  }
}

async function gone(pid: number): Promise<boolean> {
  for (let tries = 0; tries < 60; tries++) {
    if ((await startOf(pid)) === undefined) return true;
    await sleep(50);
  }
  return false;
}

describe("a job that is told to stop", () => {
  it("ends with everything it started, leaves no result, and never starts again", async () => {
    const dir = newFolder();
    const pidFile = join(dir, "child.pid");
    const waited = runCommand(dir, script(withSleeper(pidFile)), 50);
    const child = await pidIn(pidFile);
    const leader = recordOf(dir)?.pid ?? 0;

    await stopJob(dir);

    expect(await gone(leader)).toBe(true);
    expect(await gone(child)).toBe(true);
    expect(await waited).toBeUndefined();
    expect((await inspectJob(dir)).state).toBe("lost");
    await expect(runCommand(dir, script("process.exit(0)"))).rejects.toThrow("was stopped");
  });

  it("does not start when it was told to stop before anything ran in its folder", async () => {
    const dir = newFolder();
    await stopJob(dir);
    const ran = join(root, `ran-${folders}`);
    const leaveAMark = `require("node:fs").writeFileSync(${JSON.stringify(ran)}, "")`;

    await expect(runCommand(dir, script(leaveAMark))).rejects.toThrow("was stopped");
    expect(existsSync(ran)).toBe(false);
    expect((await inspectJob(dir)).state).toBe("absent");
  });

  it("ends when it names itself, if the order to stop came while it was starting", async () => {
    const dir = newFolder();
    const lateToName = fileURLToPath(new URL("../testing/late-to-name.ts", import.meta.url));
    // It is spawned, and waits to be told to go on before it says who it is.
    const started = startJob(dir, nodeJob(lateToName, [dir]));
    while ((await inspectJob(dir)).state !== "starting") await sleep(10);

    const stopped = stopJob(dir).then(() => ({ jobHadNamedItself: recordOf(dir) !== undefined }));
    writeFileSync(join(dir, "go"), "");
    const [whenStopAnswered] = await Promise.all([stopped, started]);

    expect(whenStopAnswered).toEqual({ jobHadNamedItself: true });
    expect(existsSync(join(dir, "went-on"))).toBe(false);
    expect((await waitForJob(dir)).state).toBe("lost");
    expect(await gone(recordOf(dir)?.pid ?? 0)).toBe(true);
  });

  it("keeps its result when it had already ended, also from whoever tries to start it again", async () => {
    const dir = newFolder();
    expect(await runCommand(dir, script("process.exit(4)"))).toMatchObject({ exitCode: 4, timedOut: false });
    await stopJob(dir);
    expect(await runCommand(dir, script("process.exit(0)"))).toMatchObject({ exitCode: 4, timedOut: false });

    await expect(startJob(dir, nodeJob("no-such-program.mjs", []))).rejects.toThrow("was stopped");
    expect(await inspectJob(dir)).toMatchObject({ state: "ended", result: { exitCode: 4, timedOut: false } });
  });
});

describe("a job that has something to say when it is told to stop", () => {
  const lastWord = fileURLToPath(new URL("../testing/last-word.ts", import.meta.url));

  it("says it before it ends, and is not ended before", async () => {
    const dir = newFolder();
    await startJob(dir, nodeJob(lastWord, [dir, "says"]));
    expect((await inspectJob(dir)).state).toBe("running");

    await stopJob(dir);

    expect(await inspectJob(dir)).toEqual({ state: "ended", result: { lastWord: "what it consumed" } });
    expect(await gone(recordOf(dir)?.pid ?? 0)).toBe(true);
  });

  it("is ended when it does not listen, once the time it was given is over", async () => {
    const dir = newFolder();
    await startJob(dir, nodeJob(lastWord, [dir, "deaf"]));
    const leader = recordOf(dir)?.pid ?? 0;
    const askedAt = Date.now();

    await stopJob(dir, 400);

    expect(Date.now() - askedAt).toBeGreaterThanOrEqual(400);
    expect(await gone(leader)).toBe(true);
    expect((await inspectJob(dir)).state).toBe("lost");
  });
});

describe("jobs that share a mark", () => {
  it("are stopped together: the next one does not start, and one that is starting ends", async () => {
    const round = newFolder();
    mkdirSync(round, { recursive: true });
    const shared = stopMarkOf(round);
    const first = join(round, "1-lint");
    expect(await runCommand(first, script("process.exit(0)"), 50, shared)).toMatchObject({
      exitCode: 0,
      timedOut: false,
    });

    markStopped(round);

    const second = join(round, "2-tests");
    await expect(runCommand(second, script("process.exit(0)"), 50, shared)).rejects.toThrow("was stopped");
    expect((await inspectJob(second)).state).toBe("absent");
    // What ended before the mark is still what it was.
    expect((await inspectJob(first)).state).toBe("ended");
  });

  it("see the mark when they name themselves, though their own folder has none", async () => {
    const round = newFolder();
    const dir = join(round, "1-tests");
    mkdirSync(dir, { recursive: true });
    const lateToName = fileURLToPath(new URL("../testing/late-to-name.ts", import.meta.url));
    const started = startJob(dir, { ...nodeJob(lateToName, [dir]), sharedStop: stopMarkOf(round) });
    while ((await inspectJob(dir)).state !== "starting") await sleep(10);

    markStopped(round);
    writeFileSync(join(dir, "go"), "");
    await started;

    expect(existsSync(join(dir, "went-on"))).toBe(false);
    expect((await waitForJob(dir)).state).toBe("lost");
  });
});
