import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileAt, subjectsOf } from "@boros/workspace-git/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  installTestProject,
  requestOf,
  startInstallation,
  TEST_POLICY_FILE,
  type TestInstallation,
} from "./testing/installation.ts";

const TIMEOUT_MS = 60_000;
const BOROS = join(import.meta.dirname, "..", "bin", "boros.mjs");
const NODE_FLAGS = ["--disable-warning=ExperimentalWarning"];

/** Each step pauses this long, so that a kill has a good chance of landing in the middle of the work. */
const STEP_PAUSE_MS = 120;

/**
 * Long enough for a second boros to start and find the first one still working, on a machine that
 * is busy with other tests. The tests do not wait this long: they wait for the run to be under way.
 */
const LONG_PAUSE_MS = 8_000;

/**
 * For how long the runtime takes no work in the test that waits for it: long enough that a boros
 * that did not wait would end, on any machine, before the runtime takes work again.
 */
const HOLD_MS = 3_000;

/**
 * How long after the start each run is killed. The whole run takes about a second, so these land
 * before the first effect, during each step and around the merge.
 */
const KILL_AFTER_MS = [0, 90, 180, 280, 400, 540, 700, 900];

let installed: TestInstallation;
beforeEach(async () => {
  installed = await installTestProject();
  // The paths in the files are relative, and boros is started from the folder that holds them.
  writeFileSync(
    join(installed.folder, "project.json"),
    JSON.stringify({ ...installed.project, repository: "project.git" }),
  );
  const request = requestOf(
    "books",
    { title: "Add the book model", path: "model.txt", content: "a book\n", waitMs: STEP_PAUSE_MS },
    { title: "Add the endpoint", path: "endpoint.txt", content: "GET /books\n", waitMs: STEP_PAUSE_MS },
  );
  writeFileSync(join(installed.folder, "request.json"), JSON.stringify(request));
  writeFileSync(join(installed.folder, "policy.yaml"), TEST_POLICY_FILE);
});
afterEach(() => installed.remove());

const withProject = ["--project", "project.json", "--data", "data", "--policy", "policy.yaml"];

function boros(...args: string[]) {
  return spawnSync(process.execPath, [...NODE_FLAGS, BOROS, ...args], {
    cwd: installed.folder,
    encoding: "utf8",
  });
}

/** Whether a folder, or any folder under it, holds the record that a job writes once it is running. */
function holdsAJob(folder: string): boolean {
  if (!existsSync(folder)) return false;
  return readdirSync(folder, { withFileTypes: true }).some((entry) =>
    entry.isDirectory() ? holdsAJob(join(folder, entry.name)) : entry.name === "job.json",
  );
}

/** Waits until the boros that was started has a run under way, however slow the machine is. */
async function untilARunIsUnderWay(): Promise<void> {
  const runs = join(installed.folder, "data", "runs");
  for (let tries = 0; tries < 600 && !holdsAJob(runs); tries++) await sleep(50);
  if (!holdsAJob(runs)) throw new Error("boros never started the run.");
}

function startBoros(...args: string[]): ChildProcess {
  return spawn(process.execPath, [...NODE_FLAGS, BOROS, ...args], { cwd: installed.folder, stdio: "ignore" });
}

describe("the boros command", () => {
  it(
    "says the quota of the runtimes of its policy: the scripted one has none to read",
    () => {
      startInstallation(installed);
      const said = boros("quota", ...withProject);
      expect(said.stdout).toBe("scripted  has no quota that boros can read\n");
      expect(said.status).toBe(0);
    },
    TIMEOUT_MS,
  );

  it(
    "delivers a request from files, through the real entry point",
    async () => {
      expect(boros("submit", "request.json", ...withProject).stdout).toBe("books  accepted\n");
      const run = boros("run", ...withProject);

      expect(run.status).toBe(0);
      expect(run.stdout).toMatch(/^books {2}merged at [0-9a-f]{10} {2}\(2 sessions, .+\)\n$/);
      expect(boros("status", ...withProject).stdout).toBe(
        `0 under way, 1 merged in the last 24 hours\n${run.stdout}`,
      );
    },
    TIMEOUT_MS,
  );

  it(
    "waits for a runtime that takes no work now when it is told to, and then delivers",
    async () => {
      // The script refuses the first run of the step, and takes it when it is asked again later.
      const actions = [
        { kind: "postpone", ms: HOLD_MS, marker: "come-back.marker" },
        { kind: "write", path: "late.txt", content: "done\n" },
      ];
      const later = {
        stream: "later",
        intent: "Sell books in the shop.",
        steps: [{ title: "Add the late file", script: { actions } }],
      };
      writeFileSync(join(installed.folder, "later.json"), JSON.stringify(later));
      expect(boros("submit", "later.json", ...withProject).stdout).toBe("later  accepted\n");

      const run = boros("run", "--wait", ...withProject);
      expect(run.status).toBe(0);
      expect(run.stdout).toMatch(/^later {2}merged at [0-9a-f]{10} {2}\(2 sessions, /);
    },
    TIMEOUT_MS,
  );

  it(
    "explains how to use it when the command is missing, and fails",
    async () => {
      const result = boros();
      expect(result.status).toBe(2);
      expect(result.stderr).toContain("usage: boros <command>");
    },
    TIMEOUT_MS,
  );

  it(
    "refuses a request it cannot read, says why, and records nothing",
    async () => {
      // An installation that is there: a request that cannot be read starts none, and status reads this one.
      startInstallation(installed);
      const noIntent = { steps: [{ title: "Add the model", instructions: "Create it." }] };
      writeFileSync(join(installed.folder, "bad.json"), JSON.stringify(noIntent));
      const result = boros("submit", "bad.json", ...withProject);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("boros:");
      expect(boros("status", ...withProject).stdout).toBe("0 under way, 0 merged in the last 24 hours\n");
    },
    TIMEOUT_MS,
  );

  it(
    "refuses to work in a folder where another boros is working",
    async () => {
      const slow = requestOf("slow", {
        title: "Take a while",
        path: "slow.txt",
        content: "done\n",
        waitMs: LONG_PAUSE_MS,
      });
      writeFileSync(join(installed.folder, "slow.json"), JSON.stringify(slow));
      boros("submit", "slow.json", ...withProject);
      const running = startBoros("run", ...withProject);
      const finished = once(running, "exit");
      await untilARunIsUnderWay();
      const second = boros("run", ...withProject);

      expect(second.status).toBe(1);
      expect(second.stderr).toContain("Another boros is working in this folder");
      // The first one was not disturbed: it is still at its step, and is ended here, not waited for.
      expect(boros("status", ...withProject).stdout).toMatch(
        /^1 under way, 0 merged in the last 24 hours\nslow {2}running, /,
      );
      boros("stop", ...withProject);
      await finished;
    },
    TIMEOUT_MS,
  );
});

describe("the stop command", () => {
  it(
    "ends the boros that is working and the run under way, and the next run says that run was lost and delivers the request",
    async () => {
      const slow = requestOf("slow", {
        title: "Take a while",
        path: "slow.txt",
        content: "done\n",
        waitMs: LONG_PAUSE_MS,
      });
      writeFileSync(join(installed.folder, "slow.json"), JSON.stringify(slow));
      boros("submit", "slow.json", ...withProject);
      const working = startBoros("run", ...withProject);
      const finished = once(working, "exit");
      await untilARunIsUnderWay();

      expect(boros("stop", ...withProject).stdout).toBe(
        "stopped 1 under way, and the boros that was working\n",
      );
      await finished;
      expect(boros("status", ...withProject).stdout).toMatch(
        /^1 under way, 0 merged in the last 24 hours\nslow {2}running, step 1 of 1, attempt 1/,
      );
      expect(boros("stop", ...withProject).stdout).toBe("stopped 0 under way\n");

      // The run that was ended left no report. It is paid again, so the next boros says so, once.
      // It names the folder as it finds it, from the folder it was started in.
      const runs = join(realpathSync(installed.folder), "data", "runs", "slow");
      const run = readdirSync(runs).join();
      const again = boros("run", ...withProject);
      expect(again.stderr).toBe(
        `boros: The run ${run} of the stream slow was lost without a report, and is started again. Its folder is ${join(runs, run)}.\n`,
      );
      expect(again.stdout).toMatch(/^slow {2}merged at [0-9a-f]{10} {2}\(1 session, /);
    },
    TIMEOUT_MS,
  );
});

describe("the boros process, killed for real", () => {
  it.each(KILL_AFTER_MS)(
    "%i ms after it started: the next run delivers the request once",
    async (killAfterMs) => {
      boros("submit", "request.json", ...withProject);
      const doomed = startBoros("run", ...withProject);
      // Listening from the start: a late kill may find the process already finished.
      const gone = once(doomed, "exit");
      await sleep(killAfterMs);
      doomed.kill("SIGKILL");
      await gone;

      const survivor = boros("run", ...withProject);
      const { repository } = installed.project;
      expect(survivor.stderr).toBe("");
      expect(survivor.stdout).toMatch(/^books {2}merged at [0-9a-f]{10} {2}\(\d sessions, .+\)\n$/);
      expect(await subjectsOf(repository, "main")).toEqual([
        "Add the endpoint",
        "Add the book model",
        "Start the project",
      ]);
      expect(await fileAt(repository, "main", "model.txt")).toBe("a book");
      expect(await fileAt(repository, "main", "endpoint.txt")).toBe("GET /books");
    },
    TIMEOUT_MS,
  );
});
