import { mkdirSync, rmSync, statSync, utimesSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { endJobForNow, markStopped, reapJob, startJob, wasJobEndedForNow } from "../control.ts";
import { lostStartsOfFolder } from "../index.ts";
import { recordOf, writeWhole } from "../job-files.ts";
import { table } from "../testing/machine-in-memory.ts";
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

describe("a job that was ended for now", () => {
  it("is said to be so until its folder is started again", async () => {
    await job.play("waits");
    await endJobForNow(job.dir);
    expect(wasJobEndedForNow(job.dir)).toBe(true);
    const again = await job.play("waits");
    expect(wasJobEndedForNow(job.dir)).toBe(false);
    signal(again.pid);
  });
});

describe("a start that had not named itself when the folder was started again", () => {
  it("has its exit kept as its own, and never as that of the start that came after", async () => {
    const first = await job.playOneThatNeverNamesItself("first\n");
    const start = job.idOfThisStart();
    const second = await job.play("waits", "second\n");
    signal(first.pid, "SIGTERM");
    await Promise.all([first.isNamed, job.recordWasKept()]);
    const ofFirst = { start, ending: { kind: "signal", signal: "SIGTERM" }, outputEnd: "first\n" };
    expect(await lostStartsOfFolder(job.dir)).toEqual([ofFirst]);
    expect(recordOf(job.dir)?.pid).toBe(second.pid);

    await endJobForNow(job.dir);
    const ofSecond = {
      start: second.start,
      ending: { kind: "ended_by_boros" },
      ...signs,
      outputEnd: "second\n",
    };
    expect(await lostStartsOfFolder(job.dir)).toEqual([ofFirst, ofSecond]);
  });

  it.each([
    { what: "was told to stop", change: () => markStopped(job.dir), told: "stopped" },
    { what: "was taken away", change: () => rmSync(job.dir, { recursive: true }), told: undefined },
  ])("has nothing written once the folder $what", async ({ change }) => {
    const first = await job.playOneThatNeverNamesItself("first\n");
    const second = await job.play("waits");
    change();
    signal(first.pid);
    await Promise.all([first.isNamed, exitWasHeard(first.pid)]);
    expect(statSync(job.inFolder("lost.json"), { throwIfNoEntry: false })).toBeUndefined();
    signal(second.pid);
  });

  it("is left at once, so that the end of its process marks nothing in the folder", async () => {
    const first = await job.playOneThatNeverNamesItself("first\n");
    table.startOf.mockImplementation(async () => void (await first.isNamed));
    const second = startJob(job.dir, job.command("never-names-itself"));
    signal(first.pid);
    await first.isNamed;
    expect(recordOf(job.dir)).toBeUndefined();
    await waitUntil(() => job.pidNoted() !== first.pid);
    signal(job.pidNoted());
    await second;
  });

  it("is told once when another boros had kept it already", async () => {
    const first = await job.playOneThatNeverNamesItself("first\n");
    const kept = [{ start: job.idOfThisStart(), ending: { kind: "not_known" } }];
    writeWhole(job.inFolder("lost.json"), kept);
    await job.play("waits");
    signal(first.pid);
    await Promise.all([first.isNamed, exitWasHeard(first.pid)]);
    expect(await lostStartsOfFolder(job.dir)).toEqual(kept);
  });

  it("leaves no sign of its life to the start that comes after", async () => {
    await exitWasHeard((await job.play("exits-with-7")).pid);
    writeWhole(job.inFolder("alive"), "");
    const next = { program: process.execPath, args: ["-e", "process.exit(3)"] };
    await startJob(job.dir, next);
    expect((await lostStartsOfFolder(job.dir))[1]).toEqual({
      start: job.idOfThisStart(),
      ending: { kind: "exit_code", exitCode: 3 },
      outputEnd: "",
    });
  });

  it("is kept as not known when another boros started it", async () => {
    mkdirSync(job.dir, { recursive: true });
    writeWhole(job.inFolder("spawned"), "of another boros");
    await job.play("waits");
    expect(await lostStartsOfFolder(job.dir)).toEqual([
      { start: "of another boros", ending: { kind: "not_known" } },
    ]);
  });
});

describe("a job that is taken for lost while its process lives, since it never named itself", () => {
  it("holds up nobody who looks, and is told once its exit is heard", async () => {
    const { pid, isNamed } = await job.playOneThatNeverNamesItself("first\n");
    const longAgo = new Date(0);
    utimesSync(job.inFolder("spawned"), longAgo, longAgo);
    expect((await inspectJob(job.dir)).state).toBe("lost");
    await reapJob(job.dir);
    expect(await lostStartsOfFolder(job.dir)).toEqual([]);

    signal(pid, "SIGTERM");
    await Promise.all([isNamed, job.recordWasKept()]);
    expect(endings(await lostStartsOfFolder(job.dir))).toEqual([{ kind: "signal", signal: "SIGTERM" }]);
  });

  it("is told as its own after the folder was started again", async () => {
    const { pid, isNamed } = await job.playOneThatNeverNamesItself("first\n");
    const start = job.idOfThisStart();
    utimesSync(job.inFolder("spawned"), new Date(0), new Date(0));
    await job.play("waits");
    signal(pid, "SIGTERM");
    await Promise.all([isNamed, job.recordWasKept()]);
    expect(await lostStartsOfFolder(job.dir)).toEqual([
      { start, ending: { kind: "signal", signal: "SIGTERM" }, outputEnd: "first\n" },
    ]);
  });
});

describe("a start that is waited for no longer while its process lives", () => {
  it("is one that left a result and never named itself", async () => {
    const writesResult = `require("node:fs").writeFileSync(process.argv[1], "7"); setTimeout(() => {}, 60000);`;
    const args = ["-e", writesResult, job.inFolder("result.json")];
    await startJob(job.dir, { program: process.execPath, args });
    expect(await inspectJob(job.dir)).toEqual({ state: "ended", result: 7 });
    signal(job.pidNoted());
  });

  it("is one that did not name itself in the time it has for it", async () => {
    const { pid, isNamed } = await job.playOneThatNeverNamesItself("first\n");
    utimesSync(job.inFolder("spawned"), new Date(0), new Date(0));
    await isNamed;
    expect(recordOf(job.dir)).toBeUndefined();
    signal(pid);
  });
});

describe("a start that ended before its program ran", () => {
  it("has the output of the starts before it left out, though its process was never noted", async () => {
    await exitWasHeard((await job.play("exits-with-7", "of the first\n")).pid);
    const refused = { program: process.execPath, args: ["\0"] };
    await expect(startJob(job.dir, refused)).rejects.toThrow("null bytes");
    utimesSync(job.inFolder("spawned"), new Date(0), new Date(0));
    expect((await lostStartsOfFolder(job.dir))[1]).toEqual({
      start: job.idOfThisStart(),
      ending: { kind: "not_known" },
      outputEnd: "",
    });
  });
});

describe("a start whose program does not exist", () => {
  it("fails, and is not known once it is taken for lost", async () => {
    await expect(startJob(job.dir, { program: job.inFolder("missing"), args: [] })).rejects.toThrow("ENOENT");
    utimesSync(job.inFolder("spawned"), new Date(0), new Date(0));
    await reapJob(job.dir);
    expect(await lostStartsOfFolder(job.dir)).toEqual([
      { start: job.idOfThisStart(), ending: { kind: "not_known" }, outputEnd: "" },
    ]);
  });
});
