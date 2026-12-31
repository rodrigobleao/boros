import { existsSync, mkdirSync, readFileSync, rmSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { REAP_TIMEOUT_MS } from "../constants.ts";
import { endJobForNow, markStopped, reapJob, startJob } from "../control.ts";
import { lostStartsOfFolder } from "../index.ts";
import { writeWhole } from "../job-files.ts";
import { lostStartsWrittenIn } from "../testing/lost-jobs.ts";
import { NO_ANSWER, table } from "../testing/machine-in-memory.ts";
import { endings, exitWasHeard, playedJobs, signal } from "../testing/played-jobs.ts";
import { waitUntil } from "../testing/sleepers.ts";
import { inspectJob } from "../where-job-is.ts";

vi.mock("../machine-processes.ts", async (actual) => ({
  ...(await actual<object>()),
  ...(await import("../testing/machine-in-memory.ts")).looks,
}));
vi.mock("../process-table.ts", async (actual) => ({
  ...(await actual<object>()),
  ...(await import("../testing/machine-in-memory.ts")).table,
}));
vi.mock("node:timers/promises", async () => ({
  setTimeout: (await import("../testing/machine-in-memory.ts")).sleep,
}));

const job = playedJobs();
const signs = { lastAliveAtMs: expect.any(Number), ranForMs: expect.any(Number) };

describe("the exit of a job, heard by the boros that started it", () => {
  it.each([
    { manner: "exits-with-7", what: "its code", ending: { kind: "exit_code", exitCode: 7 } },
    {
      manner: "ends-its-group-after-code-7",
      what: "the code it told before it ended its own group",
      ending: { kind: "exit_code", exitCode: 7 },
    },
    {
      manner: "ends-its-group-after-code-of-another-start",
      what: "its signal, and not the code that another start told",
      ending: { kind: "signal", signal: "SIGKILL" },
    },
  ])("is kept at once, with $what, though nobody looks", async ({ manner, ending }) => {
    const { start } = await job.play(manner, "printed\n");
    await job.recordWasKept();
    const lost = [{ start, ending, ...signs, outputEnd: "printed\n" }];
    expect(lostStartsWrittenIn(job.dir)).toEqual(lost);
    const [{ lastAliveAtMs, ranForMs } = {}] = await lostStartsOfFolder(job.dir);
    expect([lastAliveAtMs, ranForMs].map(Number.isInteger)).toEqual([true, true]);
    await reapJob(job.dir);
    expect(await lostStartsOfFolder(job.dir)).toEqual(lost);
  });

  it.each(["SIGTERM", "SIGKILL"] as const)(
    "is kept with the signal %s that nobody of boros sent",
    async (name) => {
      const { pid } = await job.play("waits");
      signal(pid, name);
      await job.recordWasKept();
      expect(endings(await lostStartsOfFolder(job.dir))).toEqual([{ kind: "signal", signal: name }]);
    },
  );

  it("is told as ended by boros when boros ended the job", async () => {
    await job.play("waits");
    await endJobForNow(job.dir);
    expect(endings(await lostStartsOfFolder(job.dir))).toEqual([{ kind: "ended_by_boros" }]);
  });

  it("is told with its own signal when the job ended by another one than that of boros", async () => {
    const { pid } = await job.play("waits");
    table.killGroup.mockImplementation(() => signal(pid, "SIGTERM"));
    await endJobForNow(job.dir);
    expect(endings(await lostStartsOfFolder(job.dir))).toEqual([{ kind: "signal", signal: "SIGTERM" }]);
  });

  it("is kept when the job ended before it named itself, without a sign of life", async () => {
    await startJob(job.dir, { program: process.execPath, args: ["-e", "process.exit(3)"] });
    expect(lostStartsWrittenIn(job.dir)).toEqual([
      { start: job.idOfThisStart(), ending: { kind: "exit_code", exitCode: 3 }, outputEnd: "" },
    ]);
  });

  it("is waited for by whoever looks at the folder before it was heard", async () => {
    for (const look of [reapJob, lostStartsOfFolder]) {
      const { pid } = await job.play("waits");
      job.showProcessesAsGone();
      signal(pid, "SIGTERM");
      await look(job.dir);
      expect(endings(await lostStartsOfFolder(job.dir)).at(-1)).toEqual({
        kind: "signal",
        signal: "SIGTERM",
      });
      job.showProcessesAsTheyAre();
    }
  });

  it("is waited for by who looks at the folder though a look at the process says nothing", async () => {
    const { pid } = await job.play("waits");
    job.showProcessesAsGone();
    table.startOf.mockResolvedValueOnce(undefined).mockImplementationOnce(async () => {
      signal(pid, "SIGTERM");
      throw NO_ANSWER;
    });
    expect(endings(await lostStartsOfFolder(job.dir))).toEqual([{ kind: "signal", signal: "SIGTERM" }]);
  });

  it("is waited for in an ending whose limit does not hold the time without an answer", async () => {
    const { pid, isNamed } = await job.playOneThatNeverNamesItself("first\n");
    utimesSync(job.inFolder("spawned"), new Date(0), new Date(0));
    table.startOf.mockImplementationOnce(async () => {
      vi.setSystemTime(Date.now() + 10 * REAP_TIMEOUT_MS);
      writeWhole(job.inFolder("job.json"), { pid, startedAt: `tick ${pid}` });
      throw NO_ANSWER;
    });
    table.membersOf.mockResolvedValueOnce([{ pid, startedAtMs: 0 }]);
    await reapJob(job.dir);
    await isNamed;
    expect(table.killGroup.mock.calls).toEqual([[pid]]);
    expect(endings(await lostStartsOfFolder(job.dir))).toEqual([{ kind: "ended_by_boros" }]);
  });

  it("is waited for by the start that comes next, which then clears its files", async () => {
    const { pid, start } = await job.play("waits", "first\n");
    job.showProcessesAsGone();
    signal(pid, "SIGTERM");
    await startJob(job.dir, { program: process.execPath, args: ["-e", ""] });
    expect((await lostStartsOfFolder(job.dir))[0]).toEqual({
      start,
      ending: { kind: "signal", signal: "SIGTERM" },
      ...signs,
      outputEnd: "first\n",
    });
  });

  it("leaves nothing in a folder that was taken away while the exit was waited for", async () => {
    const { pid } = await job.play("waits");
    job.showProcessesAsGone();
    table.startOf.mockClear();
    const ended = reapJob(job.dir);
    await waitUntil(() => table.startOf.mock.calls.length > 1);
    rmSync(job.dir, { recursive: true });
    signal(pid);
    await ended;
    expect(existsSync(job.dir)).toBe(false);
  });

  it("is kept by the next look when it could not be written as it was heard", async () => {
    const { pid } = await job.play("waits");
    mkdirSync(job.inFolder("lost.json"));
    signal(pid, "SIGTERM");
    await exitWasHeard(pid);
    rmSync(job.inFolder("lost.json"), { recursive: true });
    const told = await lostStartsOfFolder(job.dir);
    expect(endings(told)).toEqual([{ kind: "signal", signal: "SIGTERM" }]);
    await reapJob(job.dir);
    expect(lostStartsWrittenIn(job.dir)).toEqual(told);
  });

  it("is of no lost start when the job left a result or was told to stop for good", async () => {
    const { pid } = await job.play("leaves-result");
    await waitUntil(async () => (await inspectJob(job.dir)).state === "ended");
    signal(pid);
    await exitWasHeard(pid);
    expect(await lostStartsOfFolder(job.dir)).toEqual([]);

    const second = await job.play("waits");
    markStopped(job.dir);
    signal(second.pid);
    await exitWasHeard(second.pid);
    expect(await lostStartsOfFolder(job.dir)).toEqual([]);
  });

  it("is of no lost start when the job was told to stop by a mark that it shares", async () => {
    const round = join(job.root, "round");
    const { pid } = await job.play("waits", "", join(round, "stopped"));
    markStopped(round);
    signal(pid);
    await exitWasHeard(pid);
    expect(await lostStartsOfFolder(job.dir)).toEqual([]);
  });
});

describe("two starts of one folder that were lost", () => {
  it("keep each its own output, and one that printed nothing says nothing", async () => {
    for (const printed of ["first\n", "", "third\n"]) {
      await job.play("exits-with-7", printed);
      await waitUntil(async () => (await inspectJob(job.dir)).state === "lost");
    }
    expect((await lostStartsOfFolder(job.dir)).map(({ outputEnd }) => outputEnd)).toEqual([
      "first\n",
      "",
      "third\n",
    ]);
    expect(readFileSync(job.inFolder("output.log"), "utf8")).toBe("first\nthird\n");
  });
});
