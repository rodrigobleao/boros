import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { foldersIn, inspectJob, killGroup, nodeJob, startOf } from "@boros/jobs";
import { pidWrittenIn, startSleeperOfNoJob, waitUntilGone } from "@boros/jobs/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EXIT_OK, RUNS_FOLDER } from "../constants.ts";
import {
  installTestProject,
  requestOf,
  TEST_POLICY_FILE,
  type TestInstallation,
} from "../testing/installation.ts";
import { PID_FILE_VARIABLE } from "../testing/pid-file-variable.ts";
import { describeLossWithTimesHidden, HOW_NOT_KNOWN, hideTimesOfLoss } from "../testing/words-of-loss.ts";

const TIMEOUT_MS = 60_000;
const BOROS = join(import.meta.dirname, "..", "..", "bin", "boros.mjs");
const BOROS_WHOSE_RUNS_LAST = join(import.meta.dirname, "..", "testing", "boros-whose-runs-last.ts");
const NODE_FLAGS = ["--disable-warning=ExperimentalWarning"];

const books = requestOf("books", { title: "Add the book model", path: "model.txt", content: "a book\n" });

let installed: TestInstallation;
let leadersOfGroups: number[] = [];
beforeEach(async () => {
  installed = await installTestProject();
  leadersOfGroups = [];
  const environment = { [PID_FILE_VARIABLE]: inFolder("left.pid") };
  writeFileSync(inFolder("project.json"), JSON.stringify({ ...installed.project, environment }));
  writeFileSync(inFolder("policy.yaml"), TEST_POLICY_FILE);
  writeFileSync(inFolder("books.json"), JSON.stringify(books));
});
afterEach(() => {
  for (const leader of leadersOfGroups.filter((pid) => pid > 0)) killGroup(leader);
  installed.remove();
});

const inFolder = (name: string) => join(installed.folder, name);

function boros(...args: string[]) {
  const installation = ["--project", "project.json", "--data", installed.dataDir, "--policy", "policy.yaml"];
  return spawnSync(process.execPath, [...NODE_FLAGS, BOROS, ...args, ...installation], {
    cwd: installed.folder,
    encoding: "utf8",
  });
}

function startBorosWhoseRunsLast(): ChildProcess {
  const files = [inFolder("project.json"), inFolder("policy.yaml"), installed.dataDir];
  const { program, args } = nodeJob(BOROS_WHOSE_RUNS_LAST, files);
  return spawn(program, args, { cwd: installed.folder, stdio: ["ignore", "ignore", "inherit"] });
}

async function failOnceBorosEnds(ended: Promise<unknown[]>): Promise<never> {
  const [code] = await ended;
  throw new Error(`The boros whose runs last ended by itself, with the exit code ${code}.`);
}

async function onlyRunUnderWay(): Promise<{ readonly run: string; readonly pid: number }> {
  const runs = join(installed.dataDir, RUNS_FOLDER, "books");
  const [run = "", ...others] = foldersIn(runs);
  expect(others).toEqual([]);
  const status = await inspectJob(join(runs, run));
  if (status.state !== "running") throw new Error(`The run ${run} is ${status.state}.`);
  return { run, pid: status.pid };
}

async function killBorosThenItsRun() {
  const doomed = startBorosWhoseRunsLast();
  const gone = once(doomed, "exit");
  try {
    const left = await Promise.race([pidWrittenIn(inFolder("left.pid")), failOnceBorosEnds(gone)]);
    const { run, pid } = await onlyRunUnderWay();
    leadersOfGroups.push(left, pid);
    doomed.kill("SIGKILL");
    await gone;
    process.kill(pid, "SIGKILL");
    await waitUntilGone(pid);
    return { run, left };
  } finally {
    doomed.kill("SIGKILL");
  }
}

function historyOfBooks(): string {
  const history = boros("history", "books");
  expect(history.status).toBe(EXIT_OK);
  return history.stdout;
}

const saidOfProcesses = (history: string) =>
  history
    .split("\n")
    .map((line) => line.replace(/^\S+ {2}/, ""))
    .filter((line) => line.includes("process"));

describe("a process in a group of its own, deaf to the signal to end, of a run that died after its boros", () => {
  it(
    "is ended by the boros that starts again, which leaves one of no job alone, and the history says how the run was lost and how many it left, also after a third start",
    async () => {
      expect(boros("submit", "books.json").stdout).toBe("books  accepted\n");
      const { run, left } = await killBorosThenItsRun();
      const ofNoJob = startSleeperOfNoJob();
      leadersOfGroups.push(ofNoJob);
      process.kill(left, "SIGTERM");
      expect(await startOf(left)).toBeDefined();

      const again = boros("run");

      const folder = join(installed.dataDir, RUNS_FOLDER, "books", run);
      expect(hideTimesOfLoss(again.stderr)).toBe(
        describeLossWithTimesHidden(run, "books", HOW_NOT_KNOWN, folder),
      );
      expect(again.stdout).toMatch(/^books {2}merged at /);
      await waitUntilGone(left);
      expect(await startOf(ofNoJob)).toBeDefined();
      const history = historyOfBooks();
      expect(saidOfProcesses(hideTimesOfLoss(history))).toEqual([
        `a start of the run ${run} was lost: ${HOW_NOT_KNOWN}, last alive at <instant>, had run for <time>`,
        `1 process left by the run ${run} was ended`,
      ]);

      expect(boros("run").status).toBe(EXIT_OK);
      expect(historyOfBooks()).toBe(history);
    },
    TIMEOUT_MS,
  );
});
