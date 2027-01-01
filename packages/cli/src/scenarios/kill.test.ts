import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { readdirSync, realpathSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { foldersIn, inspectJob } from "@boros/jobs";
import { fileAt, subjectsOf } from "@boros/workspace-git/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  installTestProject,
  requestOf,
  startInstallation,
  TEST_POLICY_FILE,
  type TestInstallation,
} from "../testing/installation.ts";
import { describeLossWithTimesHidden, HOW_NOT_KNOWN, hideTimesOfLoss } from "../testing/words-of-loss.ts";

const TIMEOUT_MS = 60_000;
const BOROS = join(import.meta.dirname, "..", "..", "bin", "boros.mjs");
const NODE_FLAGS = ["--disable-warning=ExperimentalWarning"];

/** How often a test asks whether what it waits for holds, and how many times before it gives up. */
const POLL_MS = 50;
const POLLS = 600;

/**
 * Long enough for a second boros to start and find the first one still working, or for a kill to land
 * while a run is under way, on a machine that is busy with other tests. A test waits for the run to be
 * under way, not this long: only a boros that finishes the work waits for the pause to end.
 */
const LONG_PAUSE_MS = 8_000;

/**
 * For how long the runtime takes no work in the test that waits for it: long enough that a boros
 * that did not wait would end, on any machine, before the runtime takes work again.
 */
const HOLD_MS = 3_000;

let installed: TestInstallation;
beforeEach(async () => {
  installed = await installTestProject();
  // The paths in the files are relative, and boros is started from the folder that holds them.
  writeFileSync(
    join(installed.folder, "project.json"),
    JSON.stringify({ ...installed.project, repository: "project.git" }),
  );
  writeFileSync(join(installed.folder, "request.json"), JSON.stringify(books()));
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

/** The request of the stream books, whose two steps pause as long as they are given before writing. */
function books(modelWaitMs = 0, endpointWaitMs = 0) {
  return requestOf(
    "books",
    { title: "Add the book model", path: "model.txt", content: "a book\n", waitMs: modelWaitMs },
    { title: "Add the endpoint", path: "endpoint.txt", content: "GET /books\n", waitMs: endpointWaitMs },
  );
}

/** Asks until there is an answer, however slow the machine is, and says what it waited for if none comes. */
async function until<T>(what: string, ask: () => Promise<T | undefined>): Promise<T> {
  for (let poll = 0; poll < POLLS; poll++) {
    const answer = await ask();
    if (answer !== undefined) return answer;
    await sleep(POLL_MS);
  }
  throw new Error(`The test waited for ${what}, and it never came.`);
}

/** The folders of the runs of a stream, as boros names them from the folder it was started in. */
function runsOf(stream: string): string[] {
  const runs = join(realpathSync(installed.folder), "data", "runs", stream);
  return foldersIn(runs).map((run) => join(runs, run));
}

/** The pid of a run of a stream that has written its record and whose process is alive, if one has. */
async function runningPidOf(stream: string): Promise<number | undefined> {
  for (const run of runsOf(stream)) {
    const status = await inspectJob(run);
    if (status.state === "running") return status.pid;
  }
  return undefined;
}

/** Waits until a run of the stream has named itself and is alive, and gives its pid. */
function untilARunIsUnderWay(stream: string): Promise<number> {
  return until(`a run of ${stream} under way`, () => runningPidOf(stream));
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
      expect(run.stdout).toMatch(/^books {2}merged at [0-9a-f]{10} {2}\(2 sessions, .+50\.00\n$/);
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
      await untilARunIsUnderWay("slow");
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
      await untilARunIsUnderWay("slow");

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
      const told = describeLossWithTimesHidden(run, "slow", "boros ended its process", join(runs, run));
      expect(hideTimesOfLoss(again.stderr)).toBe(told);
      expect(again.stdout).toMatch(/^slow {2}merged at [0-9a-f]{10} {2}\(1 session, /);
    },
    TIMEOUT_MS,
  );
});

const DELIVERED = ["Add the endpoint", "Add the book model", "Start the project"];

/** Where each case kills boros, waiting for that point, and the error output that the next run then says. */
const KILLS = [
  {
    when: "before any run starts",
    request: books(),
    kill: async (doomed: ChildProcess, gone: Promise<unknown>): Promise<string> => {
      doomed.kill("SIGKILL");
      await gone;
      expect(foldersIn(join(installed.folder, "data", "runs")).flatMap(runsOf)).toEqual([]);
      return "";
    },
  },
  {
    when: "with the run under way, which is ended after it",
    request: books(LONG_PAUSE_MS),
    kill: async (doomed: ChildProcess, gone: Promise<unknown>): Promise<string> => {
      const run = await untilARunIsUnderWay("books");
      doomed.kill("SIGKILL");
      await gone;
      process.kill(run, "SIGKILL");
      // Two folders would be joined into a name that the line below does not match.
      const folder = runsOf("books").join();
      return describeLossWithTimesHidden(basename(folder), "books", HOW_NOT_KNOWN, folder);
    },
  },
  {
    when: "after the commit of the first step, with the run of the second under way",
    request: books(0, LONG_PAUSE_MS),
    kill: async (doomed: ChildProcess, gone: Promise<unknown>): Promise<string> => {
      // The first commit follows the end of the first run, so a run alive after it is the second one.
      await until("the first commit and the second run", async () => {
        const made: string[] = await subjectsOf(installed.project.repository, "boros/books").catch(() => []);
        return made.includes("Add the book model") ? await runningPidOf("books") : undefined;
      });
      doomed.kill("SIGKILL");
      await gone;
      return "";
    },
  },
];

describe("the boros process, killed for real", () => {
  it.each(KILLS)(
    "$when: the next run says what it found and delivers the request once",
    async ({ request, kill }) => {
      writeFileSync(join(installed.folder, "books.json"), JSON.stringify(request));
      boros("submit", "books.json", ...withProject);
      const doomed = startBoros("run", ...withProject);
      const expectedError = await kill(doomed, once(doomed, "exit"));

      const survivor = boros("run", ...withProject);
      expect(hideTimesOfLoss(survivor.stderr)).toBe(expectedError);
      expect(survivor.stdout).toMatch(/^books {2}merged at [0-9a-f]{10} {2}\(\d sessions, .+50\.00\n$/);
      expect(await subjectsOf(installed.project.repository, "main")).toEqual(DELIVERED);
      expect(await fileAt(installed.project.repository, "main", "model.txt")).toBe("a book");
      expect(await fileAt(installed.project.repository, "main", "endpoint.txt")).toBe("GET /books");
    },
    TIMEOUT_MS,
  );
});
