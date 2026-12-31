import { appendFileSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { OUTPUT_FILE, RESULT_FILE } from "../constants.ts";
import { markStopped, reapJob, startJob, waitForJob } from "../control.ts";
import { countEndedProcessesOfEachStart } from "../ended-processes.ts";
import { type ExecSpec, nodeJob, runCommand } from "../exec.ts";
import { recordOf } from "../job-files.ts";
import { kill, startOf } from "../process-table.ts";
import { startCommandNobodyWaitsFor } from "../testing/nobody-waits.ts";
import { inspectJob } from "../where-job-is.ts";

const root = mkdtempSync(join(tmpdir(), "boros-jobs-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

let folders = 0;
const newFolder = () => join(root, `job-${++folders}`);

/** A command that runs a script with Node and has the time limit a test wants. */
const script = (source: string, timeoutMs = 20_000): ExecSpec => ({
  program: process.execPath,
  args: ["-e", source],
  cwd: root,
  env: { PATH: process.env["PATH"] ?? "" },
  timeoutMs,
});

/** Starts a process that sleeps for a minute, writes its id in a file, and goes on with `then`. */
const withSleeper = (pidFile: string, then: string) => `
  const child = require("node:child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" });
  require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(child.pid));
  ${then}
`;

const WAIT_FOREVER = "setTimeout(() => {}, 60000);";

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

describe("a command run as a job", () => {
  it("leaves how it ended and what it printed in its folder", async () => {
    const dir = newFolder();
    const result = await runCommand(dir, script('console.log("2 tests failed"); process.exit(3)'));

    expect(result).toEqual({ exitCode: 3, timedOut: false, tookMs: expect.any(Number) });
    expect(readFileSync(join(dir, OUTPUT_FILE), "utf8")).toContain("2 tests failed");
    expect((await inspectJob(dir)).state).toBe("ended");
  });

  it("gets nothing of the environment of whoever started it", async () => {
    const dir = newFolder();
    process.env["BOROS_TEST_SECRET"] = "do not pass on";
    const spec = script("console.log(JSON.stringify(Object.keys(process.env).sort()))");
    await runCommand(dir, spec);

    expect(readFileSync(join(dir, OUTPUT_FILE), "utf8")).not.toContain("BOROS_TEST_SECRET");
  });

  it("runs in the folder it was given", async () => {
    const dir = newFolder();
    await runCommand(dir, { ...script("console.log(process.cwd())"), cwd: realpathSync(root) });

    expect(readFileSync(join(dir, OUTPUT_FILE), "utf8")).toBe(`${realpathSync(root)}\n`);
  });

  it("is ended at its time limit, with every process it started", async () => {
    const dir = newFolder();
    const pidFile = join(dir, "child.pid");
    const started = runCommand(dir, script(withSleeper(pidFile, WAIT_FOREVER), 1_500));
    const child = await pidIn(pidFile);

    expect(await started).toEqual({ exitCode: null, timedOut: true, tookMs: expect.any(Number) });
    expect(await gone(child)).toBe(true);
  });

  it("says why when the program does not exist", async () => {
    const result = await runCommand(newFolder(), { ...script("0"), program: "no-such-program-here" });
    expect(result).toEqual({
      exitCode: null,
      timedOut: false,
      startError: expect.any(String),
      tookMs: expect.any(Number),
    });
  });

  it("says why when the system refuses to start the program for any other reason", async () => {
    const file = join(root, "plain.txt");
    writeFileSync(file, "no folder");
    const result = await runCommand(newFolder(), { ...script("0"), program: join(file, "program") });
    expect(result).toEqual({
      exitCode: null,
      timedOut: false,
      startError: "Error: spawn ENOTDIR",
      tookMs: expect.any(Number),
    });
  });

  it("is not run again when the folder shows that it already ran", async () => {
    const dir = newFolder();
    const counter = join(root, "counter.txt");
    writeFileSync(counter, "");
    const spec = script(`require("node:fs").appendFileSync(${JSON.stringify(counter)}, "x")`);
    await runCommand(dir, spec);
    await runCommand(dir, spec);

    expect(readFileSync(counter, "utf8")).toBe("x");
  });

  it("has its folder made ready before each start, and neither when it already ran nor once it was stopped", async () => {
    const dir = newFolder();
    let timesMadeReady = 0;
    const makeFolderReady = () => {
      timesMadeReady += 1;
      appendFileSync(join(dir, OUTPUT_FILE), "ready\n");
    };
    const asked = () => runCommand(dir, { ...script('console.log("ran")'), makeFolderReady });
    await asked();
    await asked();
    expect(timesMadeReady).toBe(1);

    rmSync(join(dir, RESULT_FILE));
    expect((await inspectJob(dir)).state).toBe("lost");
    await asked();
    expect(readFileSync(join(dir, OUTPUT_FILE), "utf8")).toBe("ready\nran\nready\nran\n");

    rmSync(join(dir, RESULT_FILE));
    markStopped(dir);
    await expect(asked()).rejects.toThrow("was stopped and does not start");
    expect(timesMadeReady).toBe(2);
  });

  it("leaves no process behind when it ends by itself", async () => {
    const dir = newFolder();
    const pidFile = join(dir, "child.pid");
    await runCommand(dir, script(withSleeper(pidFile, "setTimeout(() => process.exit(0), 300);")));

    expect(await gone(await pidIn(pidFile))).toBe(true);
  });

  it("runs to its end under a time limit longer than a timer of Node can hold", async () => {
    const thirtyDaysMs = 30 * 24 * 60 * 60 * 1_000;
    const ends = script("setTimeout(() => process.exit(0), 300);", thirtyDaysMs);

    expect(await runCommand(newFolder(), ends)).toMatchObject({ exitCode: 0, timedOut: false });
  });
});

describe("a job whose starter is gone", () => {
  it("goes on, and whoever looks at its folder later finds it and waits for its result", async () => {
    const dir = newFolder();
    // The job ends when it is told to, by a file, so that nothing here depends on how fast the machine is.
    const go = join(root, `go-${folders}`);
    const waitForIt = `const fs = require("node:fs"); setInterval(() => { if (fs.existsSync(${JSON.stringify(go)})) { console.log("late"); process.exit(0); } }, 20)`;
    const spec = script(waitForIt);
    // Nobody waits for this call: it stands for a process that started the job and died.
    void runCommand(dir, spec, 60_000);
    let state = (await inspectJob(dir)).state;
    for (let tries = 0; tries < 400 && state !== "running"; tries++) {
      await sleep(50);
      state = (await inspectJob(dir)).state;
    }

    expect(state).toBe("running");
    writeFileSync(go, "");
    expect(await runCommand(dir, spec)).toMatchObject({ exitCode: 0, timedOut: false });
    expect(readFileSync(join(dir, OUTPUT_FILE), "utf8").match(/late/g)).toHaveLength(1);
  });
});

describe("a job that was killed", () => {
  it("is found lost, and what it left running is ended before the next one starts", async () => {
    const dir = newFolder();
    const pidFile = join(dir, "child.pid");
    await startCommandNobodyWaitsFor(dir, script(withSleeper(pidFile, WAIT_FOREVER)));
    const orphan = await pidIn(pidFile);
    const leader = recordOf(dir)?.pid ?? 0;

    expect(kill(leader)).toBe(true);
    expect(await gone(leader)).toBe(true);
    expect((await inspectJob(dir)).state).toBe("lost");
    // The wrapper was killed before it could end what it started.
    expect(await startOf(orphan)).toBeDefined();

    let completeEndingsWhenMadeReady = 0;
    const makeFolderReady = () => {
      completeEndingsWhenMadeReady = countEndedProcessesOfEachStart(dir).length;
    };
    const next = await runCommand(dir, { ...script("process.exit(0)"), makeFolderReady });
    expect(next).toMatchObject({ exitCode: 0, timedOut: false });
    expect(completeEndingsWhenMadeReady).toBe(1);
    expect(await gone(orphan)).toBe(true);
  });

  it("is ended as a whole group while its leader lives", async () => {
    const dir = newFolder();
    const pidFile = join(dir, "child.pid");
    void runCommand(dir, script(withSleeper(pidFile, WAIT_FOREVER)), 60_000);
    const child = await pidIn(pidFile);
    const leader = recordOf(dir)?.pid ?? 0;

    await reapJob(dir);

    expect(await gone(leader)).toBe(true);
    expect(await gone(child)).toBe(true);
    expect((await waitForJob(dir)).state).toBe("lost");
  });
});

describe("a start that still waits for its process to say who it is", () => {
  it("leaves the folder alone when that process ends after the folder was started again", async () => {
    const dir = newFolder();
    const pidFile = join(dir, "first.pid");
    // The first process never says who it is as a job, so its start goes on waiting for it.
    const unnamed = `require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); ${WAIT_FOREVER}`;
    const first = startJob(dir, { program: process.execPath, args: ["-e", unnamed] });
    const firstPid = await pidIn(pidFile);

    // The folder is started again with a job that names itself only when told, and then the first process is killed.
    const lateToName = fileURLToPath(new URL("../testing/late-to-name.ts", import.meta.url));
    const second = startJob(dir, nodeJob(lateToName, [dir]));
    const killed = kill(firstPid);
    await first;
    // The end of the first process says nothing about the job that is starting now: no record of it is left.
    const record = recordOf(dir);
    const { state } = await inspectJob(dir);
    writeFileSync(join(dir, "go"), "");
    await second;

    expect(killed).toBe(true);
    expect(record).toBeUndefined();
    expect(state).toBe("starting");
    expect(await waitForJob(dir)).toEqual({ state: "ended", result: { exitCode: 0, timedOut: false } });
  });
});

describe("a folder where nothing ran", () => {
  it("has no job, and nothing to end", async () => {
    const dir = newFolder();
    expect((await inspectJob(dir)).state).toBe("absent");
    await expect(reapJob(dir)).resolves.toBeUndefined();
  });

  it("holds a lost job when the program started in it never names itself", async () => {
    const dir = newFolder();
    const silent = fileURLToPath(new URL("../testing/silent.mjs", import.meta.url));
    await startJob(dir, nodeJob(silent, []));
    expect((await waitForJob(dir)).state).toBe("lost");
  });
});
