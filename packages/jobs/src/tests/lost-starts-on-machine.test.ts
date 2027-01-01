import { execFile } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { endJobForNow, reapJob, startJob, waitForJob } from "../control.ts";
import { nodeJob } from "../exec.ts";
import { endProcessesLeftByEndedJobs, lostStartsOfFolder } from "../index.ts";
import { readJson, recordOf } from "../job-files.ts";
import { kill } from "../process-table.ts";
import { lostStartsWrittenIn } from "../testing/lost-jobs.ts";
import { killAndWaitUntilGone, waitUntil, waitUntilGone } from "../testing/sleepers.ts";
import { inspectJob } from "../where-job-is.ts";

const inTesting = (name: string) => fileURLToPath(new URL(`../testing/${name}`, import.meta.url));

let root = "";
let dir = "";
let leftToKill: number[] = [];
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "boros-lost-starts-"));
  dir = join(root, "job");
  leftToKill = [];
});
afterEach(() => {
  for (const pid of leftToKill) kill(pid);
  rmSync(root, { recursive: true, force: true });
});

const start = (...manner: string[]) =>
  startJob(dir, nodeJob(inTesting("dies-without-result.ts"), [dir, ...manner]));

async function askAnotherBoros(asked: string): Promise<void> {
  const { program, args } = nodeJob(inTesting("another-boros.ts"), [dir, asked]);
  await promisify(execFile)(program, args);
}

function leaderOfJob(): number {
  const pid = recordOf(dir)?.pid ?? 0;
  expect(pid).toBeGreaterThan(0);
  leftToKill.push(pid);
  return pid;
}

const lostWith = (ending: object) => [
  expect.objectContaining({ ending, lastAliveAtMs: expect.any(Number), ranForMs: expect.any(Number) }),
];

describe("a lost start of a real job", () => {
  it.each([
    { manner: "exits", exitCode: 7, outputEnd: "about to exit\n" },
    { manner: "throws", exitCode: 1, outputEnd: expect.any(String) },
  ])(
    "is told with the code that the job exited with, though it kills its own group as it exits",
    async (job) => {
      await start(job.manner);
      expect(await waitForJob(dir)).toEqual({ state: "lost" });
      const [lost, ...others] = await lostStartsOfFolder(dir);
      expect(others).toEqual([]);
      expect(lost).toMatchObject({
        ending: { kind: "exit_code", exitCode: job.exitCode },
        outputEnd: job.outputEnd,
      });
    },
  );

  it("is told with the signal that ended the job when boros did not send it", async () => {
    await start();
    kill(leaderOfJob());
    await waitForJob(dir);
    expect(lostStartsWrittenIn(dir)).toEqual(lostWith({ kind: "signal", signal: "SIGKILL" }));
  });

  it.each([
    { by: "this boros", end: () => endJobForNow(dir) },
    { by: "another process of boros", end: () => askAnotherBoros("ends-job") },
  ])("is told as ended by boros when it was ended by $by", async ({ end }) => {
    await start();
    leaderOfJob();
    await end();
    expect((await lostStartsOfFolder(dir)).map(({ ending }) => ending)).toEqual([{ kind: "ended_by_boros" }]);
    await reapJob(dir);
  });

  it("is none when a start is asked over a job that lives, which goes on alone", async () => {
    await start();
    const pid = leaderOfJob();
    await start();
    expect(await inspectJob(dir)).toEqual({ state: "running", pid });
    expect(await lostStartsOfFolder(dir)).toEqual([]);
    await reapJob(dir);
  });

  it("is told as not known when the boros that started it was gone, and is kept when it is found over", async () => {
    await askAnotherBoros("starts-job");
    await killAndWaitUntilGone(leaderOfJob());
    const told = await lostStartsOfFolder(dir);
    expect(told).toEqual(lostWith({ kind: "not_known" }));

    const answered = told.map((lost) => ({ kind: "lost", folder: dir, start: lost.start, lost }));
    expect(await endProcessesLeftByEndedJobs(root, 1)).toEqual(answered);
    expect(lostStartsWrittenIn(dir)).toEqual(told);
  });
});

describe("a job whose folder was taken away", () => {
  it("still ends what it started when it exits, though it cannot tell its exit", async () => {
    const pidFile = join(root, "child.pid");
    await start("waits-with-child", pidFile);
    leaderOfJob();
    await waitUntil(() => readJson(pidFile) !== undefined);
    const child = Number(readJson(pidFile));
    leftToKill.push(child);
    rmSync(dir, { recursive: true });
    await waitUntilGone(child);
  });
});
