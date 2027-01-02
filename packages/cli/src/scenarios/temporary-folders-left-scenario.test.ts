import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runRequest } from "@boros/application/testing";
import { inspectJob, killGroup, nodeJob, reapJob, temporaryFolderOfJob } from "@boros/jobs";
import { pidWrittenIn, waitUntilGone } from "@boros/jobs/testing";
import { EffectIdSchema, StreamIdSchema } from "@boros/kernel";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EXIT_OK, RUNS_FOLDER } from "../constants.ts";
import { COUNT_FILE_VARIABLE } from "../testing/count-file-variable.ts";
import {
  installTestProject,
  startInstallation,
  TEST_POLICY_FILE,
  type TestInstallation,
} from "../testing/installation.ts";
import { OUTLIVES_BOROS_VARIABLE } from "../testing/outlives-boros-variable.ts";
import { PID_FILE_VARIABLE } from "../testing/pid-file-variable.ts";
import {
  listTemporaryFoldersOfJobs,
  useTemporaryFolderInside,
} from "../testing/temporary-folders-of-runs.ts";

const TIMEOUT_MS = 60_000;
const SHORT_LIMIT_MS = 500;
const LONG_LIMIT_MS = 600_000;
const WAIT = { timeout: TIMEOUT_MS, interval: 50 };
const BOROS = join(import.meta.dirname, "..", "..", "bin", "boros.mjs");
const BOROS_THAT_STARTS_WORK = join(import.meta.dirname, "..", "testing", "boros-that-starts-work.ts");
const NODE_FLAGS = ["--disable-warning=ExperimentalWarning"];
const OF_NO_RUN = "boros-of-someone-else";

const run = { stream: StreamIdSchema.parse("books"), id: EffectIdSchema.parse("run-of-dead-boros") };

let installed: TestInstallation;
let temporary = "";
let leadersOfGroups: number[] = [];
beforeEach(async () => {
  installed = await installTestProject();
  temporary = useTemporaryFolderInside(installed.folder);
  leadersOfGroups = [];
  mkdirSync(join(temporary, OF_NO_RUN));
  writeFileSync(join(temporary, OF_NO_RUN, "kept"), "as it was");
  writeFileSync(inFolder("project.json"), JSON.stringify(installed.project));
  writeFileSync(inFolder("policy.yaml"), TEST_POLICY_FILE);
  startInstallation(installed);
});
afterEach(async () => {
  await reapJob(folderOfRun());
  for (const leader of leadersOfGroups) killGroup(leader);
  vi.unstubAllEnvs();
  installed.remove();
});

const inFolder = (name: string) => join(installed.folder, name);
const folderOfRun = () => join(installed.dataDir, RUNS_FOLDER, run.stream, run.id);

async function startRunThatKillsItsBoros(
  environment: Readonly<Record<string, string>>,
  timeoutMs: number,
): Promise<void> {
  const request = runRequest({
    path: installed.folder,
    run,
    workspace: { stream: run.stream, path: installed.folder },
    environment: { ...environment, [OUTLIVES_BOROS_VARIABLE]: "yes" },
    limits: { costUsd: 1, timeoutMs },
  });
  const asked = JSON.stringify({ kind: "run", request });
  const { program, args } = nodeJob(BOROS_THAT_STARTS_WORK, [installed.dataDir, asked]);
  const boros = spawn(program, args, { stdio: ["ignore", "ignore", "inherit"] });
  expect(await once(boros, "exit")).toEqual([null, "SIGKILL"]);
}

const stateOfRun = async () => (await inspectJob(folderOfRun())).state;

async function killRunThatLeftProcess(): Promise<void> {
  await startRunThatKillsItsBoros({ [PID_FILE_VARIABLE]: inFolder("left.pid") }, LONG_LIMIT_MS);
  leadersOfGroups.push(await pidWrittenIn(inFolder("left.pid")));
  const status = await inspectJob(folderOfRun());
  if (status.state !== "running") throw new Error(`The run is ${status.state}.`);
  process.kill(status.pid, "SIGKILL");
  await waitUntilGone(status.pid);
}

async function letRunEndByItself(): Promise<void> {
  await startRunThatKillsItsBoros({ [COUNT_FILE_VARIABLE]: inFolder("run.count") }, LONG_LIMIT_MS);
  await expect.poll(stateOfRun, WAIT).toBe("ended");
}

async function letRunPassItsLimit(): Promise<void> {
  await startRunThatKillsItsBoros({}, SHORT_LIMIT_MS);
  await expect.poll(stateOfRun, WAIT).toBe("ended");
  expect(await inspectJob(folderOfRun())).toMatchObject({ result: { ending: { cause: "time_limit" } } });
}

function startBoros(): void {
  const installation = ["--project", "project.json", "--data", installed.dataDir, "--policy", "policy.yaml"];
  const { status, stderr } = spawnSync(process.execPath, [...NODE_FLAGS, BOROS, "run", ...installation], {
    cwd: installed.folder,
    encoding: "utf8",
  });
  expect({ status, stderr }).toEqual({ status: EXIT_OK, stderr: "" });
}

describe("the temporary folder of a run that ended after its boros was killed, and that nobody waits for", () => {
  it.each([
    ["was killed itself, with a process of it left", killRunThatLeftProcess],
    ["ended by itself", letRunEndByItself],
    ["went past its time limit", letRunPassItsLimit],
  ])(
    "is gone after the next start when the run %s, and after one more, and a folder of no run stays",
    async (_how, endRun) => {
      await endRun();
      expect(existsSync(temporaryFolderOfJob(folderOfRun()))).toBe(true);

      for (let start = 0; start < 2; start++) {
        startBoros();
        expect(listTemporaryFoldersOfJobs(temporary)).toEqual([]);
        expect(readdirSync(join(temporary, OF_NO_RUN))).toEqual(["kept"]);
      }
      for (const left of leadersOfGroups) await waitUntilGone(left);
    },
    TIMEOUT_MS,
  );
});
