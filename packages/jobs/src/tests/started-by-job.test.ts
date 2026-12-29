import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type ExecSpec, nodeJob } from "../exec.ts";
import { readJson, recordOf, writeWhole } from "../job-files.ts";
import { livingProcessesOfJob } from "../job-processes.ts";
import { kill, startOf } from "../process-table.ts";
import { startCommandNobodyWaitsFor } from "../testing/nobody-waits.ts";
import {
  killAndWaitUntilGone,
  type Sleeper,
  sleeperNamedIn,
  startSleeperOfNoJob,
  startSleeperScript,
  waitUntil,
} from "../testing/sleepers.ts";

let root = "";
let leftToKill: number[] = [];
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "boros-started-by-job-"));
  leftToKill = [];
});
afterEach(() => {
  for (const pid of leftToKill.filter((left) => left > 0)) kill(pid);
  rmSync(root, { recursive: true, force: true });
});

const script = (source: string): ExecSpec => ({
  program: process.execPath,
  args: ["-e", source],
  cwd: root,
  env: { PATH: process.env["PATH"] ?? "" },
  timeoutMs: 60_000,
});

type JobAtWork = { dir: string; leader: number; sleeper: Sleeper };

async function startJobWithSleeper(name: string, options: object): Promise<JobAtWork> {
  const dir = join(root, name);
  const pidsFile = join(root, `${name}.json`);
  await startCommandNobodyWaitsFor(dir, script(startSleeperScript(pidsFile, options)));
  const sleeper = await sleeperNamedIn(pidsFile);
  const leader = recordOf(dir)?.pid ?? 0;
  leftToKill.push(leader, sleeper.parent, sleeper.pid);
  return { dir, leader, sleeper };
}

function startSleeperToKill(...args: string[]): number {
  const pid = startSleeperOfNoJob(...args);
  leftToKill.push(pid);
  return pid;
}

async function pidsOfJob(dir: string): Promise<number[]> {
  return (await livingProcessesOfJob(dir)).map(({ pid }) => pid);
}

const isListed = (dir: string, pid: number) =>
  JSON.stringify(readJson(join(dir, "processes.json")) ?? []).includes(`"pid":${pid},`);

const inGroupOfItsOwn = { detached: true };
const withEmptyEnvironment = { detached: true, env: {} };

describe("a process that a job started in a group of its own", () => {
  it("is one of the job while the job lives, and still by its mark alone once the leader was killed", async () => {
    const { dir, leader, sleeper } = await startJobWithSleeper("job", inGroupOfItsOwn);
    const whileItLives = await pidsOfJob(dir);
    expect(whileItLives).toEqual(expect.arrayContaining([sleeper.parent, sleeper.pid]));
    expect(whileItLives).not.toContain(leader);
    expect(whileItLives).not.toContain(process.pid);

    await killAndWaitUntilGone(leader);
    await killAndWaitUntilGone(sleeper.parent);
    rmSync(join(dir, "processes.json"), { force: true });
    expect(await livingProcessesOfJob(dir)).toEqual([
      { pid: sleeper.pid, startedAt: await startOf(sleeper.pid) },
    ]);
  });

  it("is one of the job though its environment is empty, once the leader saw it", async () => {
    const { dir, leader, sleeper } = await startJobWithSleeper("job", withEmptyEnvironment);
    await waitUntil(() => isListed(dir, sleeper.pid));

    await killAndWaitUntilGone(leader);
    await killAndWaitUntilGone(sleeper.parent);
    expect(await pidsOfJob(dir)).toEqual([sleeper.pid]);

    await killAndWaitUntilGone(sleeper.pid);
    expect(await pidsOfJob(dir)).toEqual([]);
  });
});

describe("a process that a job did not start", () => {
  it("is none of its own: not one of another live job, nor one of no job", async () => {
    const [mine, other] = await Promise.all([
      startJobWithSleeper("mine", inGroupOfItsOwn),
      startJobWithSleeper("other", withEmptyEnvironment),
    ]);
    const mark = String(readJson(join(mine.dir, "spawned")));
    const ofNoJob = startSleeperToKill();
    const namesTheMark = startSleeperToKill(`BOROS_JOB_MARKS=${mark}`);

    const ofMine = await pidsOfJob(mine.dir);
    expect(ofMine).toContain(mine.sleeper.pid);
    for (const pid of [other.leader, other.sleeper.parent, other.sleeper.pid, ofNoJob, namesTheMark]) {
      expect(ofMine).not.toContain(pid);
    }
    const ofOther = await pidsOfJob(other.dir);
    expect(ofOther).toContain(other.sleeper.pid);
    expect(ofOther).not.toContain(mine.sleeper.pid);
  });

  it("is none of its own when the list names its number with another start", async () => {
    const pid = startSleeperToKill();
    const startedAt = await startOf(pid);
    const leaveListIn = (name: string, start: string | undefined) => {
      const dir = join(root, name);
      mkdirSync(dir);
      writeWhole(join(dir, "processes.json"), [{ pid, startedAt: start }]);
      return dir;
    };
    expect(await livingProcessesOfJob(leaveListIn("same", startedAt))).toEqual([{ pid, startedAt }]);
    expect(await livingProcessesOfJob(leaveListIn("other", `${startedAt}0`))).toEqual([]);
  });
});

describe("a job that was started inside another", () => {
  it("shares what it starts with the job around it, and not the other way", async () => {
    const outer = join(root, "outer");
    const inner = join(root, "inner");
    const pidsFile = join(root, "inner.json");
    const inside = fileURLToPath(new URL("../testing/runs-command-inside.ts", import.meta.url));
    const spec = JSON.stringify(script(startSleeperScript(pidsFile, inGroupOfItsOwn)));
    await startCommandNobodyWaitsFor(outer, { ...script(""), ...nodeJob(inside, [inner, spec]) });
    const sleeper = await sleeperNamedIn(pidsFile);
    const leaders = [outer, inner].map((dir) => recordOf(dir)?.pid ?? 0);
    leftToKill.push(...leaders, sleeper.parent, sleeper.pid);
    const ofInner = [leaders[1], sleeper.parent, sleeper.pid];
    const waitsForInner = (await pidsOfJob(outer)).filter((pid) => !ofInner.includes(pid));
    leftToKill.push(...waitsForInner);

    for (const pid of [...waitsForInner, ...leaders, sleeper.parent]) await killAndWaitUntilGone(pid);
    for (const dir of [outer, inner]) rmSync(join(dir, "processes.json"), { force: true });
    expect(await pidsOfJob(outer)).toContain(sleeper.pid);
    expect(await pidsOfJob(inner)).toEqual([sleeper.pid]);
  });
});
