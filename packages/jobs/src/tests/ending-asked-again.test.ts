import { mkdirSync, rmSync, statSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { REAP_POLL_MS, REAP_TIMEOUT_MS } from "../constants.ts";
import { reapJob, stopJob, waitForJob } from "../control.ts";
import { countEndedProcessesOfEachStart } from "../index.ts";
import { writeWhole } from "../job-files.ts";
import {
  ENDED,
  jobOnMachineInMemory,
  looks,
  MARK,
  marked,
  NO_ANSWER,
  processOf,
  record,
  signalled,
  sleep,
  table,
} from "../testing/machine-in-memory.ts";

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

const job = jobOnMachineInMemory();
const counts = () => countEndedProcessesOfEachStart(job.dir);

describe("an ending that does not come to its end", () => {
  const known = (pids: string) =>
    `Processes of the job in ${job.dir} may be left. The last ones known: ${pids}.`;
  const unreadable = new Error("EISDIR: illegal operation on a directory");

  it("fails once the time to end is over, naming the folder and the processes, and goes on when asked again", async () => {
    job.leaveResult();
    job.machine = [marked(301), marked(302)];
    table.kill.mockReturnValue(true);
    await expect(waitForJob(job.dir)).rejects.toThrow(
      new Error(`${known("301, 302")} Error: They do not end.`),
    );
    expect(sleep).toHaveBeenCalledTimes(REAP_TIMEOUT_MS / REAP_POLL_MS + 1);
    expect(sleep).toHaveBeenCalledWith(REAP_POLL_MS);
    expect(counts()).toEqual([]);

    table.kill.mockImplementation((pid) => job.takeAway(pid));
    expect(await waitForJob(job.dir)).toEqual(ENDED);
    expect(counts()).toEqual([{ start: MARK, count: 2 }]);
  });

  it("goes on when the machine cannot be listed, and keeps the result", async () => {
    job.leaveResult();
    writeWhole(job.inFolder("processes.json"), [record(301), record(302)]);
    job.machine = [processOf(301)];
    looks.listMarkedProcesses.mockRejectedValueOnce(NO_ANSWER);
    expect(await waitForJob(job.dir)).toEqual(ENDED);
    expect(signalled()).toEqual([301]);
  });

  it("fails for a reason that is not of the machine, naming what the folder names", async () => {
    writeWhole(job.inFolder("processes.json"), [record(301), record(302)]);
    looks.listMarkedProcesses.mockRejectedValueOnce(unreadable);
    await expect(waitForJob(job.dir)).rejects.toThrow(
      new Error(`${known("100, 301, 302")} ${unreadable}`, { cause: unreadable }),
    );
    expect(signalled()).toEqual([]);
  });

  it("fails, naming the folder, when the list of the job cannot be read, and goes on once it can", async () => {
    job.leaveResult();
    mkdirSync(job.inFolder("processes.json"));
    await expect(waitForJob(job.dir)).rejects.toThrow(`${known("none")} Error: EISDIR`);
    rmSync(job.inFolder("processes.json"), { recursive: true });
    expect(await waitForJob(job.dir)).toEqual(ENDED);
  });

  it("names the processes that the last look found, when a later look fails", async () => {
    job.machine = [marked(301)];
    table.kill.mockReturnValue(true);
    sleep.mockImplementationOnce(async () => {
      table.membersOf.mockRejectedValueOnce(unreadable);
    });
    await expect(reapJob(job.dir)).rejects.toThrow(new Error(`${known("301")} ${unreadable}`));
  });

  it("says that none is known when the folder names none", async () => {
    job.loseBeforeItNamedItself();
    looks.listMarkedProcesses.mockRejectedValueOnce(unreadable);
    await expect(reapJob(job.dir)).rejects.toThrow(new Error(`${known("none")} ${unreadable}`));
  });

  it("gives the same number when it was cut short after the note and before the signals", async () => {
    job.machine = [marked(301), marked(302)];
    table.kill.mockImplementationOnce(() => {
      throw new Error("the process that does the ending died");
    });
    await expect(waitForJob(job.dir)).rejects.toThrow("died");
    expect(job.pidsLeft()).toEqual([301, 302]);
    expect(counts()).toEqual([]);

    job.takeAway(301);
    await waitForJob(job.dir);
    expect(counts()).toEqual([{ start: MARK, count: 2 }]);
  });
});

describe("an ending that is complete", () => {
  it("is not done again: nothing is looked at or signalled, and the number is the same", async () => {
    job.machine = [marked(301)];
    await waitForJob(job.dir);
    const { ino } = statSync(job.inFolder("endings.json"));
    for (const asked of [...Object.values(looks), table.kill]) asked.mockClear();
    job.machine = [marked(302)];

    await waitForJob(job.dir);
    await stopJob(job.dir);
    await reapJob(job.dir);

    for (const asked of [...Object.values(looks), table.kill]) expect(asked).not.toHaveBeenCalled();
    expect(counts()).toEqual([{ start: MARK, count: 1 }]);
    expect(statSync(job.inFolder("endings.json")).ino).toBe(ino);
  });

  it("gives two that ask at once one number", async () => {
    job.machine = [marked(301), marked(302)];
    await Promise.all([waitForJob(job.dir), stopJob(job.dir)]);
    expect(job.pidsLeft()).toEqual([]);
    expect(counts()).toEqual([{ start: MARK, count: 2 }]);
  });

  it("gives that number also to one that looked before it was complete and signals after", async () => {
    job.machine = [marked(301), marked(302)];
    const seenByTheSlowOne = job.withoutMarks();
    let answerTheSlowOne = () => {};
    looks.listLivingProcesses.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answerTheSlowOne = () => resolve(seenByTheSlowOne);
        }),
    );
    const slow = waitForJob(job.dir);
    await vi.waitUntil(() => looks.listLivingProcesses.mock.calls.length > 0);
    job.takeAway(302);
    await waitForJob(job.dir);
    expect(counts()).toEqual([{ start: MARK, count: 1 }]);

    answerTheSlowOne();
    await slow;
    expect(signalled()).toEqual([301]);
    expect(counts()).toEqual([{ start: MARK, count: 1 }]);
  });

  it("stays, with its number, when the job starts again in the folder", async () => {
    job.machine = [marked(301), marked(302)];
    await waitForJob(job.dir);
    job.startAgainInFolder("77dd-second", 500);
    job.machine = [processOf(303, { marks: ["77dd-second"] }), marked(304)];
    await waitForJob(job.dir);
    expect(signalled()).toEqual([301, 302, 303]);
    expect(counts()).toEqual([
      { start: MARK, count: 2 },
      { start: "77dd-second", count: 1 },
    ]);
  });

  it("is kept for a start that left no id too", async () => {
    rmSync(job.inFolder("spawned"));
    writeWhole(job.inFolder("processes.json"), [record(301)]);
    job.machine = [processOf(301)];
    await waitForJob(job.dir);
    expect(counts()).toEqual([{ start: "", count: 1 }]);
  });
});

describe("a folder that changes hands while its job is being ended", () => {
  const next = [processOf(500), processOf(501, { parent: 500, marks: ["77dd-second"] })];
  const startAnother = () => {
    job.startAgainInFolder("77dd-second", 500);
    job.machine = next;
  };

  it("has the job that was started in it left alone, between two looks", async () => {
    job.machine = [marked(301)];
    sleep.mockImplementationOnce(async () => startAnother());
    await reapJob(job.dir);
    expect(table.killGroup).not.toHaveBeenCalled();
    expect(job.machine).toEqual(next);
  });

  it("has the job that was started in it left alone, in the middle of a look", async () => {
    looks.listMarkedProcesses.mockImplementationOnce(async () => {
      startAnother();
      return job.machine;
    });
    await waitForJob(job.dir);
    expect(signalled()).toEqual([]);
    expect(table.killGroup).not.toHaveBeenCalled();
    expect(counts()).toEqual([]);
  });

  it("has no group looked at once it was taken away in the middle of a look", async () => {
    table.startOf.mockImplementation(async () => void rmSync(job.dir, { recursive: true, force: true }));
    await reapJob(job.dir);
    expect(table.membersOf).not.toHaveBeenCalled();
    expect(statSync(job.dir, { throwIfNoEntry: false })).toBeUndefined();
  });

  it("has nothing written in it once it was taken away", async () => {
    looks.listMarkedProcesses.mockImplementationOnce(async () => {
      rmSync(job.dir, { recursive: true });
      return [];
    });
    expect(await waitForJob(job.dir)).toEqual({ state: "lost" });
    expect(statSync(job.dir, { throwIfNoEntry: false })).toBeUndefined();
  });
});
