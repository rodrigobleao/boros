import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { RunRequestSchema } from "@boros/application";
import { foldersIn, inspectJob } from "@boros/jobs";
import { fileAt } from "@boros/workspace-git/testing";
import { afterEach, beforeEach, expect, it } from "vitest";
import { installTestProject, TEST_POLICY_FILE, type TestInstallation } from "../testing/installation.ts";

const TIMEOUT_MS = 60_000;
const WAIT = { timeout: 30_000, interval: 50 };
const LONG_PAUSE_MS = 8_000;
const BOROS = join(import.meta.dirname, "..", "..", "bin", "boros.mjs");
const WITH_PROJECT = ["--project", "project.json", "--data", "data", "--policy", "policy.yaml"];

let installed: TestInstallation;
beforeEach(async () => {
  installed = await installTestProject();
});
afterEach(() => installed.remove());

function startBoros(...args: string[]) {
  const flags = ["--disable-warning=ExperimentalWarning", BOROS, ...args, ...WITH_PROJECT];
  return spawn(process.execPath, flags, { cwd: installed.folder, stdio: "ignore" });
}

async function carryOutBoros(...args: string[]): Promise<void> {
  const [exitCode] = await once(startBoros(...args), "exit");
  expect(exitCode).toBe(0);
}

async function pidOfRunThatWroteIn(runs: string, file: string): Promise<number | undefined> {
  const [run] = existsSync(runs) ? foldersIn(runs) : [];
  if (run === undefined || !existsSync(file)) return undefined;
  const status = await inspectJob(join(runs, run));
  return status.state === "running" ? status.pid : undefined;
}

it(
  "a runner that is killed in the middle of the first run of a step leaves its files and its session to the next start",
  async () => {
    const folder = realpathSync(installed.folder);
    const actions = [
      { kind: "append", path: "books.txt", content: "a book\n" },
      { kind: "wait", ms: LONG_PAUSE_MS },
    ];
    const steps = [{ title: "Add a book", script: { actions } }];
    const files = {
      "project.json": JSON.stringify({ ...installed.project, repository: "project.git" }),
      "request.json": JSON.stringify({ stream: "books", intent: "Sell books in the shop.", steps }),
      "policy.yaml": TEST_POLICY_FILE,
    };
    for (const [name, content] of Object.entries(files)) writeFileSync(join(folder, name), content);
    await carryOutBoros("submit", "request.json");
    const doomed = startBoros("run");
    const gone = once(doomed, "exit");
    const written = join(folder, "data", "workspaces", "books", "books.txt");
    const findRun = () => pidOfRunThatWroteIn(join(folder, "data", "runs", "books"), written);
    await expect.poll(findRun, WAIT).toBeDefined();
    const runner = await findRun();
    doomed.kill("SIGKILL");
    await gone;
    if (runner !== undefined) process.kill(runner, "SIGKILL");

    await carryOutBoros("run");

    expect(await fileAt(installed.project.repository, "main", "books.txt")).toBe("a book\na book");
    const runs = join(folder, "data", "runs", "books");
    const asked = foldersIn(runs).map((run) =>
      RunRequestSchema.parse(JSON.parse(readFileSync(join(runs, run, "request.json"), "utf8"))),
    );
    const ofTheStep = asked.filter(({ purpose }) => purpose === "implement");
    expect(ofTheStep.map(({ session }) => session)).toEqual(ofTheStep.map(({ run }) => `scripted-${run.id}`));
    expect(ofTheStep).toHaveLength(1);
  },
  TIMEOUT_MS,
);
