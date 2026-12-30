import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startJob, waitForJob } from "../control.ts";
import { type ExecSpec, nodeJob, runCommand } from "../exec.ts";
import { readJson, writeWhole } from "../job-files.ts";
import { sleeperNamedIn, startSleeperScript } from "../testing/sleepers.ts";

let root = "";
let dir = "";
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "boros-marks-and-looks-"));
  dir = join(root, "job");
  vi.stubEnv("BOROS_JOB_MARKS", "11aa-outer");
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

const list = () => join(dir, "processes.json");
const output = () => readFileSync(join(dir, "output.log"), "utf8");

const PRINT_ENVIRONMENT = "console.log(JSON.stringify(process.env))";

function printedEnvironment(): Record<string, string> {
  const { __CF_USER_TEXT_ENCODING: _addedByMacos, ...printed } = JSON.parse(output());
  return printed;
}

const script = (source: string, env: Record<string, string> = {}): ExecSpec => ({
  program: process.execPath,
  args: ["-e", source],
  cwd: root,
  env,
  timeoutMs: 60_000,
});

const joins = (manner: string) =>
  nodeJob(fileURLToPath(new URL("../testing/joins.ts", import.meta.url)), [dir, manner]);

describe("the mark of a job", () => {
  it("is handed to its command with the marks around it, in an environment that is otherwise the one of its spec", async () => {
    const env = { STORE_DIR: "/caches/store", BOROS_JOB_MARKS: "named-by-the-spec" };
    await runCommand(dir, script(PRINT_ENVIRONMENT, env));

    const mark = readJson(join(dir, "spawned"));
    expect(mark).toEqual(expect.stringMatching(/^[0-9a-f-]{36}$/));
    expect(printedEnvironment()).toEqual({
      STORE_DIR: "/caches/store",
      BOROS_JOB_MARKS: `11aa-outer,${mark}`,
    });
  });

  it("is handed to a job whatever environment the job is started with", async () => {
    const env = { BOROS_JOB_MARKS: "named-by-whoever-starts-it" };
    await startJob(dir, { program: process.execPath, args: ["-e", PRINT_ENVIRONMENT], env });
    await waitForJob(dir);

    expect(printedEnvironment()).toEqual({
      BOROS_JOB_LEADER: "1",
      BOROS_JOB_MARKS: `11aa-outer,${readJson(join(dir, "spawned"))}`,
    });
  });
});

describe("the looks of a job at what it started", () => {
  it("end with one right before the result, which sees what no look at an interval saw", async () => {
    const pidsFile = join(root, "pids.json");
    await runCommand(dir, script(startSleeperScript(pidsFile, {}, "process.exit(0)")));

    const { pid } = await sleeperNamedIn(pidsFile);
    expect(readJson(list())).toEqual([{ pid, startedAt: expect.any(String) }]);
  });

  it("do not fail the job when they fail, and say so in its output", async () => {
    const said = "boros did not see every process of this job, and looks again: Error: ";
    const waitsForIt = `
      const fs = require("node:fs");
      fs.mkdirSync(${JSON.stringify(list())});
      setInterval(() => {
        if (!fs.readFileSync(${JSON.stringify(join(dir, "output.log"))}, "utf8").includes(${JSON.stringify(said)})) return;
        fs.rmdirSync(${JSON.stringify(list())});
        process.exit(0);
      }, 20);
    `;
    expect(await runCommand(dir, script(waitsForIt))).toMatchObject({ exitCode: 0, timedOut: false });
    expect(output()).toContain(said);
  });

  it("do not keep a job alive that has nothing left to do", async () => {
    await startJob(dir, joins("ends"));
    expect(await waitForJob(dir)).toEqual({ state: "lost" });
  });

  it("are not taken by a process that leads no job, whose group is the one of whoever started it", async () => {
    mkdirSync(dir);
    const { program, args } = joins("finishes");
    const [exitCode] = await once(spawn(program, args, { env: {}, stdio: "ignore" }), "exit");

    expect(exitCode).toBe(0);
    expect(readJson(join(dir, "result.json"))).toBe("done");
    expect(existsSync(list())).toBe(false);
  });

  it("start from nothing in a folder that is started again", async () => {
    mkdirSync(dir);
    writeWhole(list(), [{ pid: process.pid, startedAt: "in an earlier start" }]);
    const silent = fileURLToPath(new URL("../testing/silent.mjs", import.meta.url));
    await startJob(dir, nodeJob(silent, []));
    expect(existsSync(list())).toBe(false);
  });
});
