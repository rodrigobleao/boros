import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PROCESS_LOOK_INTERVAL_MS } from "../constants.ts";
import { reapJob, startJob, stopJob } from "../control.ts";
import { type ExecSpec, nodeJob, runCommand } from "../exec.ts";
import { countEndedProcessesOfEachStart } from "../index.ts";
import { readJson, recordOf, writeWhole } from "../job-files.ts";
import { livingProcessesOfJob } from "../job-processes.ts";
import { kill, startOf } from "../process-table.ts";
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

let root = "";
let dir = "";
let leftToKill: number[] = [];
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "boros-every-process-ended-"));
  dir = join(root, "job");
  leftToKill = [];
});
afterEach(() => {
  for (const pid of leftToKill.filter((left) => left > 0)) kill(pid);
  rmSync(root, { recursive: true, force: true });
});

const inRoot = (name: string) => join(root, name);
const leaderOf = (folder: string) => recordOf(folder)?.pid ?? 0;
const counts = () => countEndedProcessesOfEachStart(dir);
const idOfThisStart = () => readJson(join(dir, "spawned"));

const script = (source: string, timeoutMs = 60_000): ExecSpec => ({
  program: process.execPath,
  args: ["-e", source],
  cwd: root,
  env: { PATH: process.env["PATH"] ?? "" },
  timeoutMs,
});

const endsWhenTold = () =>
  `setInterval(() => { if (require("node:fs").existsSync(${JSON.stringify(inRoot("go"))})) process.exit(0); }, 20);`;
const tellToEnd = () => writeFileSync(inRoot("go"), "");

const startBothStubborn = () =>
  startStubbornNodeScript(inRoot("node.pid")) + startStubbornShellScript(inRoot("sh.pid"));

const pidsListed = (): unknown[] =>
  [readJson(join(dir, "processes.json")) ?? []].flat().map((listed) => Object(listed).pid);

async function bothStubbornOnceListed(): Promise<number[]> {
  const pids = [await pidWrittenIn(inRoot("node.pid")), await pidWrittenIn(inRoot("sh.pid"))];
  leftToKill.push(leaderOf(dir), ...pids);
  await waitUntil(() => pids.every((pid) => pidsListed().includes(pid)));
  return pids;
}

const PASSED = { exitCode: 0, timedOut: false, tookMs: expect.any(Number) };
const TIMED_OUT = { exitCode: null, timedOut: true, tookMs: expect.any(Number) };
const LIMIT_AFTER_THE_FIRST_LOOKS_MS = 5 * PROCESS_LOOK_INTERVAL_MS;

describe("a Node program and a script of sh, each in a group of its own and deaf to the signal to end", () => {
  it.each([
    { how: "left its result", end: tellToEnd, result: PASSED },
    {
      how: "passed its time limit",
      end: () => {},
      result: TIMED_OUT,
      limitMs: LIMIT_AFTER_THE_FIRST_LOOKS_MS,
    },
    { how: "was stopped", end: () => stopJob(dir), result: undefined },
    { how: "was reaped while it ran", end: () => reapJob(dir), result: undefined },
    { how: "had its leader killed", end: () => kill(leaderOf(dir)), result: undefined },
  ])("are gone once the job that started them $how, and are counted", async ({ end, result, limitMs }) => {
    const ended = runCommand(dir, script(startBothStubborn() + endsWhenTold(), limitMs), 50);
    const stubborn = await bothStubbornOnceListed();
    for (const pid of stubborn) process.kill(pid, "SIGTERM");

    await end();

    expect(await ended).toEqual(result);
    expect(await livingProcessesOfJob(dir)).toEqual([]);
    for (const pid of stubborn) await waitUntilGone(pid);
    expect(counts()).toEqual([{ start: idOfThisStart(), count: 2 }]);
  });
});

describe("a process whose parent already ended", () => {
  it("is ended with the job that started its parent", async () => {
    const parentStartsAndEnds = `
      ${startStubbornNodeScript(inRoot("grandchild.pid"))}
      require("node:fs").writeFileSync(${JSON.stringify(inRoot("parent.pid"))}, process.pid + "\\n");
      process.exit();
    `;
    const args = JSON.stringify(["-e", parentStartsAndEnds]);
    const startParent = `require("node:child_process").spawn(process.execPath, ${args}, { detached: true });`;
    const ended = runCommand(dir, script(startParent + endsWhenTold()), 50);
    const grandchild = await pidWrittenIn(inRoot("grandchild.pid"));
    leftToKill.push(leaderOf(dir), grandchild);
    await waitUntilGone(await pidWrittenIn(inRoot("parent.pid")));
    expect(await startOf(grandchild)).toBeDefined();

    tellToEnd();

    expect(await ended).toEqual(PASSED);
    await waitUntilGone(grandchild);
    expect(counts()).toEqual([{ start: idOfThisStart(), count: 1 }]);
  });
});

describe("a process that the job did not start", () => {
  it("stays: one of another job that is alive, and one of no job", async () => {
    const other = inRoot("other");
    const lasting = startSleeperScript(inRoot("other.json"), { detached: true });
    await startCommandNobodyWaitsFor(other, script(lasting));
    const ofOther = await sleeperNamedIn(inRoot("other.json"));
    const ofNoJob = startSleeperOfNoJob();
    leftToKill.push(leaderOf(other), ofOther.parent, ofOther.pid, ofNoJob);
    const ended = runCommand(dir, script(startBothStubborn() + endsWhenTold()), 50);
    const stubborn = await bothStubbornOnceListed();

    tellToEnd();

    expect(await ended).toEqual(PASSED);
    for (const pid of stubborn) await waitUntilGone(pid);
    for (const pid of [ofOther.parent, ofOther.pid, ofNoJob]) expect(await startOf(pid)).toBeDefined();
    expect((await inspectJob(other)).state).toBe("running");
  });

  it("stays when the list names its number with another start, and that number is not counted", async () => {
    const joins = fileURLToPath(new URL("../testing/joins.ts", import.meta.url));
    await startJob(dir, nodeJob(joins, [dir, "ends"]));
    await waitUntil(async () => (await inspectJob(dir)).state === "lost");
    const [listed, givenAgain] = [startSleeperOfNoJob(), startSleeperOfNoJob()];
    leftToKill.push(listed, givenAgain);
    writeWhole(join(dir, "processes.json"), [
      { pid: listed, startedAt: await startOf(listed) },
      { pid: givenAgain, startedAt: `${await startOf(givenAgain)}0` },
    ]);

    await reapJob(dir);

    await waitUntilGone(listed);
    expect(await startOf(givenAgain)).toBeDefined();
    expect(counts()).toEqual([{ start: idOfThisStart(), count: 1 }]);
  });
});

describe("the number of processes that were ended", () => {
  it("is the same when the ending is cut short after the note and before the signals, and when it is repeated", async () => {
    await startCommandNobodyWaitsFor(dir, script(startBothStubborn() + endsWhenTold()));
    const stubborn = await bothStubbornOnceListed();
    tellToEnd();
    await waitUntilGone(leaderOf(dir));

    const dies = fileURLToPath(new URL("../testing/dies-before-it-signals.ts", import.meta.url));
    const { program, args } = nodeJob(dies, [dir]);
    const [exitCode] = await once(spawn(program, args, { stdio: "ignore" }), "exit");
    expect(exitCode).toBe(9);
    for (const pid of stubborn) expect(await startOf(pid)).toBeDefined();
    expect(counts()).toEqual([]);

    const both = [{ start: idOfThisStart(), count: 2 }];
    await reapJob(dir);
    for (const pid of stubborn) await waitUntilGone(pid);
    expect(counts()).toEqual(both);
    await reapJob(dir);
    expect(counts()).toEqual(both);
  });

  it("is zero for a job that left nothing, and stays when the job starts again in the folder", async () => {
    const pidsFile = inRoot("pids.json");
    await startCommandNobodyWaitsFor(dir, script(startSleeperScript(pidsFile, { detached: true })));
    const { parent, pid } = await sleeperNamedIn(pidsFile);
    leftToKill.push(leaderOf(dir), parent, pid);
    const first = idOfThisStart();
    await killAndWaitUntilGone(leaderOf(dir));

    expect(await runCommand(dir, script("process.exit(0)"))).toEqual(PASSED);

    await waitUntilGone(pid);
    expect(counts()).toEqual([
      { start: first, count: 1 },
      { start: idOfThisStart(), count: 0 },
    ]);
  });
});
