import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { streamOf } from "@boros/application";
import { StreamIdSchema } from "@boros/kernel";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { compose } from "../commands/compose.ts";
import { waitOnTheClockUntil } from "../testing/clock-wait.ts";
import {
  installTestProject,
  requestOf,
  TEST_POLICY_FILE,
  type TestInstallation,
} from "../testing/installation.ts";

const TIMEOUT_MS = 120_000;
const BOROS = join(import.meta.dirname, "..", "..", "bin", "boros.mjs");
const NODE_FLAGS = ["--disable-warning=ExperimentalWarning"];
const LONG_RUN_MS = 8_000;
const INSTANT = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/.source;
const ENDED = "runs and gates under way that were ended, with their work kept";

let installed: TestInstallation;
beforeEach(async () => {
  installed = await installTestProject();
  writeFileSync(join(installed.folder, "project.json"), JSON.stringify(installed.project));
  writeFileSync(join(installed.folder, "policy.yaml"), TEST_POLICY_FILE);
});
afterEach(() => installed.remove());

const withProject = ["--project", "project.json", "--data", "data", "--policy", "policy.yaml"];

function boros(...words: string[]) {
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    [...NODE_FLAGS, BOROS, ...words, ...withProject],
    { cwd: installed.folder, encoding: "utf8" },
  );
  return { status, stdout, stderr };
}

const endedWell = (stdout: unknown) => ({ status: 0, stdout, stderr: "" });
const ranWell = (stdout: RegExp) => ({ status: 0, stdout: expect.stringMatching(stdout) });

function startBoros(...words: string[]): ChildProcess {
  return spawn(process.execPath, [...NODE_FLAGS, BOROS, ...words, ...withProject], {
    cwd: installed.folder,
    stdio: "ignore",
  });
}

function submitStream(name: string, waitMs?: number): void {
  const file = { title: `Add ${name}`, path: `${name}.txt`, content: `${name}\n` };
  const request = requestOf(name, waitMs === undefined ? file : { ...file, waitMs });
  writeFileSync(join(installed.folder, `${name}.json`), JSON.stringify(request));
  expect(boros("submit", `${name}.json`).stdout).toBe(`${name}  accepted\n`);
}

function hasJobStarted(folder: string): boolean {
  if (!existsSync(folder)) return false;
  return readdirSync(folder, { withFileTypes: true }).some((entry) =>
    entry.isDirectory() ? hasJobStarted(join(folder, entry.name)) : entry.name === "job.json",
  );
}

const runsOf = (name: string) => join(installed.dataDir, "runs", name);

async function readAttemptsOfRuns(name: string): Promise<number[]> {
  const app = compose(installed);
  try {
    const reading = await streamOf(app, installed.project, StreamIdSchema.parse(name));
    return (reading?.history ?? []).flatMap(({ body }) => (body.type === "RunStarted" ? [body.attempt] : []));
  } finally {
    await app.store.close();
  }
}

describe("a pause, over a real data folder", () => {
  it(
    "ends the work under way, holds through a new boros, and lets each stream into the trunk with no attempt spent",
    async () => {
      submitStream("slow", LONG_RUN_MS);
      const working = startBoros("run");
      const finished = once(working, "exit");
      await waitOnTheClockUntil(() => hasJobStarted(runsOf("slow")));

      expect(boros("pause")).toEqual(endedWell(`the project shop is paused from now on: ${ENDED}: 1\n`));
      expect(await finished).toEqual([0, null]);
      expect(boros("stop")).toEqual(endedWell("stopped 0 under way\n"));
      submitStream("books");

      expect(boros("run")).toMatchObject(
        ranWell(/^slow {2}running, step 1 of 1, attempt 1.*\nbooks {2}ready, step 1 of 1, attempt 1.*\n$/),
      );
      expect(boros("stop")).toEqual(endedWell("stopped 0 under way\n"));
      expect(existsSync(runsOf("books"))).toBe(false);
      expect(boros("pause")).toEqual(
        endedWell(
          expect.stringMatching(
            new RegExp(`^the project shop is paused already, since ${INSTANT}: ${ENDED}: 0\\n$`),
          ),
        ),
      );

      expect(boros("go")).toEqual(
        endedWell(
          expect.stringMatching(
            new RegExp(
              `^lifted for the project shop, where it stood since ${INSTANT}: the order to pause\\nthe work of the project shop goes on where it was\\n$`,
            ),
          ),
        ),
      );
      expect(boros("run")).toMatchObject(ranWell(/^slow {2}merged at .*\nbooks {2}merged at .*\n$/));
      expect(await readAttemptsOfRuns("slow")).toEqual([1]);
      expect(await readAttemptsOfRuns("books")).toEqual([1]);
    },
    TIMEOUT_MS,
  );

  it(
    "of the whole installation keeps a run that waits, until another process lifts it",
    async () => {
      submitStream("books");
      expect(boros("pause", "--all").stdout).toBe(`the installation is paused from now on: ${ENDED}: 0\n`);
      const working = startBoros("run", "--wait");
      const finished = once(working, "exit");
      await waitOnTheClockUntil(() => existsSync(join(installed.dataDir, "run.lock")));

      expect(boros("go").stdout).toMatch(
        /^nothing to lift: .*\nstill held for the installation since .*: the order to pause, which boros go --all lifts\n$/,
      );
      expect(working.exitCode).toBeNull();
      expect(boros("go", "--all").stdout).toMatch(/\nthe work of the installation goes on where it was\n$/);
      expect(await finished).toEqual([0, null]);
      expect(boros("run").stdout).toMatch(/^books {2}merged at .*\n$/);
    },
    TIMEOUT_MS,
  );
});

describe("a drain that names a stream, over a real data folder", () => {
  it(
    "lets that one alone into the trunk, holds through a new boros, and lets the other in once it is lifted",
    async () => {
      submitStream("books");
      submitStream("maps");
      expect(boros("drain", "maps", "nowhere")).toEqual({
        status: 1,
        stdout: "refused: nowhere is no stream of the project shop, so nothing was ordered\n",
        stderr: "",
      });
      expect(boros("drain", "maps")).toEqual(
        endedWell("the project shop is draining from now on: 1 stream going on, 1 waiting\n"),
      );

      const onlyMaps = ranWell(/^books {2}ready, step 1 of 1, attempt 1.*\nmaps {2}merged at .*\n$/);
      expect(boros("run")).toMatchObject(onlyMaps);
      expect(boros("run")).toMatchObject(onlyMaps);
      expect(existsSync(runsOf("books"))).toBe(false);
      expect(boros("drain", "maps").stdout).toMatch(
        new RegExp(
          `^the project shop is draining already, since ${INSTANT}: 0 streams going on, 1 waiting\\n$`,
        ),
      );

      expect(boros("go").stdout).toMatch(
        /: the order to drain\nthe work of the project shop goes on where it was\n$/,
      );
      expect(boros("run").stdout).toMatch(/^books {2}merged at .*\nmaps {2}merged at .*\n$/);
      expect(await readAttemptsOfRuns("books")).toEqual([1]);
    },
    TIMEOUT_MS,
  );
});
