import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { RecordedTroubles, runRequest } from "@boros/application/testing";
import { inspectJob, nodeJob, RESULT_FILE, reapJob, startJob } from "@boros/jobs";
import { NO_USAGE } from "@boros/kernel";
import { afterAll, describe, expect, it } from "vitest";
import { REQUEST_FILE } from "../constants.ts";
import { ProcessRuntime } from "../process-runtime.ts";
import { writeRequestAllAtOnce } from "../run-folder.ts";

const root = mkdtempSync(join(tmpdir(), "boros-runs-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const RUNNER = fileURLToPath(new URL("../testing/runner.ts", import.meta.url));
const RUNNER_OF_OLDER_BOROS = fileURLToPath(new URL("../testing/old-runner.ts", import.meta.url));
const runs = join(root, "runs");
const POLL_MS = 50;

const runtimeOfBorosStartedAgain = (troubles?: RecordedTroubles) =>
  new ProcessRuntime(runs, (dir) => nodeJob(RUNNER, [dir]), POLL_MS, troubles);
const runtime = runtimeOfBorosStartedAgain();

const refusalOfUnreadableReport = (folder: string) =>
  `The report of the run cannot be read, and the run is not started again. Its folder is ${folder}.`;

let cases = 0;
function asked(instructions: string, limits = { costUsd: 1, timeoutMs: 30_000 }) {
  const id = `run-${++cases}`;
  const path = join(root, id);
  mkdirSync(path);
  return runRequest({ path, id, instructions, limits });
}

async function fileIn(path: string, name: string): Promise<string> {
  for (;;) {
    if (existsSync(join(path, name))) return readFileSync(join(path, name), "utf8");
    await sleep(25);
  }
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function ended(pid: number): Promise<boolean> {
  for (let tries = 0; tries < 80 && isRunning(pid); tries++) await sleep(50);
  return !isRunning(pid);
}

describe("a run in a process of its own", () => {
  it("gets what was asked and leaves its report, with what it consumed and its session", async () => {
    const request = asked("count");
    const report = await runtime.start(request);

    expect(report).toEqual({
      ending: { kind: "answered", answer: { status: "done", summary: "count" } },
      usage: expect.objectContaining({ outputTokens: 7, costMicroUsd: 1_000 }),
      session: "session-1",
    });
    expect(await fileIn(request.workspace.path, "count.txt")).toBe("x");
  });

  it("is not carried out again when boros starts again after it ended", async () => {
    const request = asked("count");
    const report = await runtime.start(request);

    expect(await runtimeOfBorosStartedAgain().resume(request.run)).toEqual(report);
    expect(await fileIn(request.workspace.path, "count.txt")).toBe("x");
  });

  it("goes on when boros dies, and the boros that starts again waits for it", async () => {
    const request = asked("count slow");
    void runtime.start(request);
    await fileIn(request.workspace.path, "count.txt");

    const report = await runtimeOfBorosStartedAgain().resume(request.run);
    expect(report?.ending).toEqual({ kind: "answered", answer: { status: "done", summary: "count slow" } });
    expect(await fileIn(request.workspace.path, "count.txt")).toBe("x");
  });

  it("leaves nothing running when it ends", async () => {
    const request = asked("child");
    await runtime.start(request);
    expect(await ended(Number(await fileIn(request.workspace.path, "child.pid")))).toBe(true);
  });
});

describe("a run that passes its time limit", () => {
  it("is told to stop, and fails saying so, with its time limit as the cause", async () => {
    const report = await runtime.start(asked("obey", { costUsd: 1, timeoutMs: 600 }));
    expect(report.ending).toEqual({
      kind: "failed",
      why: "The run passed its time limit of 0 minutes and was stopped.",
      cause: "time_limit",
    });
    expect(report.usage).toEqual({ ...NO_USAGE, outputTokens: 7, costMicroUsd: 1_000 });
  });

  it("is ended anyway when its runtime does not listen, with everything it started, and says the same cause and that its counts are not known", async () => {
    const request = asked("child hang", { costUsd: 1, timeoutMs: 600 });
    const report = await runtime.start(request);

    expect(report).toEqual({
      ending: {
        kind: "failed",
        why: "The run passed its time limit of 0 minutes and was stopped.",
        cause: "time_limit",
      },
      usage: { ...NO_USAGE, notKnown: true },
    });
    expect(await ended(Number(await fileIn(request.workspace.path, "child.pid")))).toBe(true);
  });
});

describe("a run whose runtime fails", () => {
  it("reports the failure, with zero turns, instead of leaving no report", async () => {
    const report = await runtime.start(asked("crash"));
    expect(report.ending).toEqual({ kind: "failed", why: "The runtime failed: the vendor is down" });
    expect(report.ending).not.toHaveProperty("cause");
    expect(report.usage).toEqual(NO_USAGE);
  });
});

const withoutTimes = (words: string) =>
  words
    .replace(/last alive at \S+Z,/, "last alive at <instant>,")
    .replace(/had run for (?:less than 1s|\d+s)\./, "had run for <time>.");

describe("a run whose process is killed", () => {
  it("leaves no report: boros is told so, finds nothing to pick up, and may start it again", async () => {
    const request = asked("count die");
    await expect(runtime.start(request)).rejects.toThrow("ended without a report");
    expect(await runtime.resume(request.run)).toBeUndefined();
    expect((await inspectJob(runtime.folderOfRun(request.run))).state).toBe("lost");

    const again = { ...request, instructions: "count" };
    expect((await runtime.start(again)).ending.kind).toBe("answered");
    expect(await fileIn(request.workspace.path, "count.txt")).toBe("xx");
  });
});

describe("a run that was lost", () => {
  it("is told as a trouble that names it and its folder, the same way each time it is found", async () => {
    const troubles = new RecordedTroubles();
    const telling = runtimeOfBorosStartedAgain(troubles);
    const request = asked("count die");
    const { id, stream } = request.run;
    await expect(telling.start(request)).rejects.toThrow("ended without a report");
    expect(troubles.told).toEqual([]);

    expect(await telling.resume(request.run)).toBeUndefined();
    expect(await telling.resume(request.run)).toBeUndefined();

    const [first, second, ...others] = troubles.told;
    expect(others).toEqual([]);
    expect(second).toEqual(first);
    const told = { ...first, about: `the run ${id} of the stream ${stream}` };
    expect(first).toEqual(told);
    expect(told.wrong?.map(withoutTimes)).toEqual([
      `The run ${id} of the stream ${stream} was lost without a report, and is started again: its process was ended by the signal SIGKILL, last alive at <instant>, had run for <time>. Its folder is ${telling.folderOfRun(request.run)}.`,
    ]);
    expect(troubles.kindOfEachSubject.get(told.about)).toBe("ended");
    expect(troubles.ofRuntimes).toEqual([]);
  });

  it("is no trouble when it never started, or when it ended with its report", async () => {
    const troubles = new RecordedTroubles();
    const telling = runtimeOfBorosStartedAgain(troubles);

    expect(await telling.resume(asked("count").run)).toBeUndefined();
    const request = asked("count");
    const report = await telling.start(request);
    expect(await telling.resume(request.run)).toEqual(report);

    expect(troubles.told.flatMap(({ wrong }) => wrong)).toEqual([]);
    expect(troubles.ofRuntimes).toEqual([]);
  });
});

describe("a run whose report cannot be read", () => {
  it("fails whoever looks for it, naming its folder, and is not carried out again", async () => {
    const request = asked("count");
    await runtime.start(request);
    const folder = runtime.folderOfRun(request.run);
    writeFileSync(join(folder, RESULT_FILE), JSON.stringify({ outcome: "done" }));

    await expect(runtimeOfBorosStartedAgain().resume(request.run)).rejects.toThrow(
      new Error(refusalOfUnreadableReport(folder)),
    );
    await expect(runtimeOfBorosStartedAgain().resume(request.run)).rejects.toThrow(
      new Error(refusalOfUnreadableReport(folder)),
    );
    expect(await fileIn(request.workspace.path, "count.txt")).toBe("x");
  });

  it("fails whoever started it the same way, when its process left it in another form", async () => {
    const old = new ProcessRuntime(runs, (dir) => nodeJob(RUNNER_OF_OLDER_BOROS, [dir]), POLL_MS);
    const request = asked("count");
    const folder = old.folderOfRun(request.run);

    await expect(old.start(request)).rejects.toThrow(new Error(refusalOfUnreadableReport(folder)));
    await expect(runtimeOfBorosStartedAgain().resume(request.run)).rejects.toThrow(
      new Error(refusalOfUnreadableReport(folder)),
    );
  });
});

describe("a run that is told to stop", () => {
  it("says what it consumed before it ends, and its report says that it was stopped, with no cause", async () => {
    const request = asked("count obey");
    const waited = runtime.start(request);
    await fileIn(request.workspace.path, "count.txt");
    expect(await runtimeOfBorosStartedAgain().underWay()).toContainEqual(request.run);

    await runtimeOfBorosStartedAgain().stop(request.run);

    const report = await waited;
    expect(report).toEqual({
      ending: { kind: "failed", why: "The run was stopped." },
      usage: expect.objectContaining({ costMicroUsd: 1_000 }),
      session: "session-1",
    });
    expect(report.ending).not.toHaveProperty("cause");
    expect(await runtime.underWay()).not.toContainEqual(request.run);
  });

  it("is ended with everything it started when its runtime does not listen, and still leaves a report", async () => {
    const request = asked("child hang");
    const waited = runtime.start(request);
    const child = Number(await fileIn(request.workspace.path, "child.pid"));

    await runtimeOfBorosStartedAgain().stop(request.run);

    const report = await waited;
    expect(report.ending).toEqual({ kind: "failed", why: "The run was stopped." });
    expect(report.ending).not.toHaveProperty("cause");
    expect(report.usage).toEqual({ ...NO_USAGE, notKnown: true });
    expect(await ended(child)).toBe(true);
  });

  it("never starts again, and one that was stopped before it started never starts at all", async () => {
    const stopped = asked("count obey");
    const waited = runtime.start(stopped);
    await fileIn(stopped.workspace.path, "count.txt");
    await runtime.stop(stopped.run);
    await waited;
    await expect(runtime.start({ ...stopped, instructions: "count" })).rejects.toThrow("was stopped");
    expect(await fileIn(stopped.workspace.path, "count.txt")).toBe("x");

    const never = asked("count");
    await runtime.stop(never.run);
    await expect(runtime.start(never)).rejects.toThrow("was stopped");
    expect(existsSync(join(never.workspace.path, "count.txt"))).toBe(false);
  });

  it("leaves the other runs as they were", async () => {
    const kept = asked("count slow");
    const going = runtime.start(kept);
    await fileIn(kept.workspace.path, "count.txt");
    await runtime.stop(asked("count").run);
    expect((await going).ending.kind).toBe("answered");
  });
});

describe("the runs under way", () => {
  it("leave out a job in a folder whose names are not a stream and a run", async () => {
    const runsAndOthers = join(root, "runs-and-others");
    const folders = ["stream-1/run-1", "not a stream/run-1", "stream-1/not a run"].map((name) =>
      join(runsAndOthers, name),
    );
    const runnerIn = (folder: string) => nodeJob(RUNNER, [folder]);
    try {
      for (const folder of folders) {
        mkdirSync(folder, { recursive: true });
        writeRequestAllAtOnce(join(folder, REQUEST_FILE), runRequest({ path: root, instructions: "hang" }));
        await startJob(folder, runnerIn(folder));
      }

      expect(await new ProcessRuntime(runsAndOthers, runnerIn).underWay()).toEqual([
        { stream: "stream-1", id: "run-1" },
      ]);
    } finally {
      await Promise.all(folders.map(reapJob));
    }
  });
});
