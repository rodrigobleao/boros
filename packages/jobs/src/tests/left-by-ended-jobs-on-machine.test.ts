import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ExecSpec } from "../exec.ts";
import { endProcessesLeftByEndedJobs } from "../index.ts";
import { readJson, recordOf } from "../job-files.ts";
import { kill, startOf } from "../process-table.ts";
import { ended, failed } from "../testing/folders-of-jobs.ts";
import { startCommandNobodyWaitsFor } from "../testing/nobody-waits.ts";
import {
  killAndWaitUntilGone,
  sleeperNamedIn,
  startSleeperOfNoJob,
  startSleeperScript,
  waitUntil,
  waitUntilGone,
} from "../testing/sleepers.ts";
import { pidWrittenIn, startStubbornNodeScript, startStubbornShellScript } from "../testing/stubborn.ts";
import { inspectJob } from "../where-job-is.ts";

const DEPTH_OF_RUNS = 2;

let top = "";
let root = "";
let leftToKill: number[] = [];
beforeEach(() => {
  top = mkdtempSync(join(tmpdir(), "boros-left-by-ended-jobs-"));
  root = join(top, "runs");
  leftToKill = [];
});
afterEach(() => {
  vi.restoreAllMocks();
  for (const pid of leftToKill.filter((left) => left > 0)) kill(pid);
  rmSync(top, { recursive: true, force: true });
});

const endAll = async () =>
  (await endProcessesLeftByEndedJobs(root, DEPTH_OF_RUNS)).filter(({ kind }) => kind !== "lost");
const leaderOf = (dir: string) => recordOf(dir)?.pid ?? 0;
const startIn = (dir: string) => String(readJson(join(dir, "spawned")));
const go = () => join(top, "go");

const script = (source: string): ExecSpec => ({
  program: process.execPath,
  args: ["-e", source],
  cwd: top,
  env: { PATH: process.env["PATH"] ?? "" },
  timeoutMs: 60_000,
});

const endsWhenTold = () =>
  `setInterval(() => { if (require("node:fs").existsSync(${JSON.stringify(go())})) process.exit(0); }, 20);`;

const isListed = (dir: string, pid: number) =>
  JSON.stringify(readJson(join(dir, "processes.json")) ?? []).includes(`"pid":${pid},`);

async function startJobWithStubborn(
  dir: string,
  startStubborn: (pidFile: string) => string,
): Promise<number> {
  const pidFile = join(top, `${leftToKill.length}.pid`);
  await startCommandNobodyWaitsFor(dir, script(startStubborn(pidFile) + endsWhenTold()));
  const stubborn = await pidWrittenIn(pidFile);
  leftToKill.push(leaderOf(dir), stubborn);
  await waitUntil(() => isListed(dir, stubborn));
  process.kill(stubborn, "SIGTERM");
  return stubborn;
}

async function startJobWithLastingProcess(dir: string): Promise<number> {
  const pidsFile = join(top, `${leftToKill.length}.json`);
  await startCommandNobodyWaitsFor(dir, script(startSleeperScript(pidsFile, { detached: true })));
  const { parent, pid } = await sleeperNamedIn(pidsFile);
  leftToKill.push(leaderOf(dir), parent, pid);
  return pid;
}

const killLeader = (dir: string) => killAndWaitUntilGone(leaderOf(dir));

async function letItLeaveItsResult(dir: string): Promise<void> {
  writeFileSync(go(), "");
  await waitUntilGone(leaderOf(dir));
  expect(await inspectJob(dir)).toMatchObject({ state: "ended", result: { exitCode: 0, timedOut: false } });
}

describe("a process in a group of its own, deaf to the signal to end, of a job that nobody waits for", () => {
  it.each([
    { how: "had its leader killed", end: killLeader, startStubborn: startStubbornNodeScript },
    { how: "left its result", end: letItLeaveItsResult, startStubborn: startStubbornShellScript },
  ])("is ended once the job $how, and told as one, now and when asked again", async (over) => {
    const dir = join(root, "stream-1", "run-1");
    const stubborn = await startJobWithStubborn(dir, over.startStubborn);
    const live = join(root, "stream-2", "run-1");
    const elsewhere = join(top, "runs-of-another-boros", "stream-1", "run-1");
    const stay = [
      await startJobWithLastingProcess(live),
      await startJobWithLastingProcess(elsewhere),
      startSleeperOfNoJob(),
    ];
    leftToKill.push(...stay);
    await killLeader(elsewhere);
    await over.end(dir);
    expect(await startOf(stubborn)).toBeDefined();

    const told = [ended(dir, startIn(dir), 1)];
    expect(await endAll()).toEqual(told);

    await waitUntilGone(stubborn);
    for (const pid of stay) expect(await startOf(pid)).toBeDefined();
    expect((await inspectJob(live)).state).toBe("running");

    const signals = vi.spyOn(process, "kill");
    expect(await endAll()).toEqual(told);
    expect(signals).not.toHaveBeenCalled();
  });

  it("is ended though the folder of another job cannot be read, whose processes are ended once it can", async () => {
    const unreadable = join(root, "stream-1", "run-1");
    const readable = join(root, "stream-1", "run-2");
    const kept = await startJobWithStubborn(unreadable, startStubbornNodeScript);
    const stubborn = await startJobWithStubborn(readable, startStubbornNodeScript);
    for (const dir of [unreadable, readable]) await killLeader(dir);
    const inTheWay = join(unreadable, "endings.json");
    mkdirSync(inTheWay);

    const toldOfReadable = ended(readable, startIn(readable), 1);
    expect(await endAll()).toEqual([toldOfReadable, failed(unreadable, expect.stringContaining("EISDIR"))]);
    await waitUntilGone(stubborn);
    expect(await startOf(kept)).toBeDefined();

    rmSync(inTheWay, { recursive: true });
    const toldOfBoth = await endAll();
    expect(toldOfBoth).toHaveLength(2);
    expect(toldOfBoth).toEqual(
      expect.arrayContaining([toldOfReadable, ended(unreadable, startIn(unreadable), 1)]),
    );
    await waitUntilGone(kept);
  });
});
