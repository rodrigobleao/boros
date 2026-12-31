import { readdirSync, rmSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { PAUSE_BEFORE_SECOND_LOOK_MS, REAP_TIMEOUT_MS } from "../constants.ts";
import { endJobForNow, reapJob, startJob, stopJob, waitForJob } from "../control.ts";
import { runCommand } from "../exec.ts";
import { countEndedProcessesOfEachStart, lostStartsOfFolder } from "../index.ts";
import { writeWhole } from "../job-files.ts";
import {
  ENDED,
  jobOnMachineInMemory,
  LEADER,
  looks,
  MARK,
  marked,
  NO_ANSWER,
  processOf,
  signalled,
  sleep,
  table,
} from "../testing/machine-in-memory.ts";
import { inspectJob, isUnderWay } from "../where-job-is.ts";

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

const PAUSE_MS = 200;
const FAR_MORE_THAN_THE_LIMIT_MS = 10 * REAP_TIMEOUT_MS;

const job = jobOnMachineInMemory();
const counts = () => countEndedProcessesOfEachStart(job.dir);
const allSignals = () => [...signalled(), ...table.killGroup.mock.calls.flat()];

const pausesWithoutAnswer = () => sleep.mock.calls.filter(([ms]) => ms === PAUSE_MS);

const leaveUnanswered = (asked: typeof sleep, times: number) => {
  for (let look = 0; look < times; look++) asked.mockRejectedValueOnce(NO_ANSWER);
};

const EVERY_LOOK = [
  { what: "one process", asked: table.startOf },
  { what: "the group", asked: table.membersOf },
  { what: "the marks", asked: looks.listMarkedProcesses },
  { what: "every process", asked: looks.listLivingProcesses },
];

const EVERY_ENDING = [reapJob, stopJob, endJobForNow, waitForJob].map((end) => ({
  by: end.name,
  end: (dir: string): Promise<unknown> => end(dir),
}));

describe("a living job of which a look says nothing", () => {
  it.each([1, 7])(
    "is neither lost nor signalled while it is waited for, after %i such looks",
    async (times) => {
      job.machine = [processOf(LEADER), marked(301)];
      const folderBefore = readdirSync(job.dir);
      leaveUnanswered(table.startOf, times);
      const seen: unknown[] = [];
      sleep.mockImplementation(async (ms) => {
        if (ms === PAUSE_MS || readdirSync(job.dir).includes("result.json")) return;
        seen.push(...allSignals(), ...readdirSync(job.dir).filter((name) => !folderBefore.includes(name)));
        job.leaveResult();
        job.takeAway(LEADER);
      });

      expect(await waitForJob(job.dir)).toEqual(ENDED);

      expect(seen).toEqual([]);
      expect(table.killGroup).not.toHaveBeenCalled();
      expect(pausesWithoutAnswer()).toHaveLength(times);
    },
  );

  it("is told running by whoever asks once, after a pause", async () => {
    job.machine = [processOf(LEADER)];
    leaveUnanswered(table.startOf, 1);
    expect(await inspectJob(job.dir)).toEqual({ state: "running", pid: LEADER });
    leaveUnanswered(table.startOf, 1);
    expect(await isUnderWay(job.dir)).toBe(true);
    expect(sleep.mock.calls).toEqual([[PAUSE_MS], [PAUSE_MS]]);
    expect(allSignals()).toEqual([]);
  });

  it("is told with the result that it left while there was no answer", async () => {
    table.startOf.mockImplementationOnce(async () => {
      job.leaveResult();
      throw NO_ANSWER;
    });
    expect(await inspectJob(job.dir)).toEqual(ENDED);
    expect(table.startOf).toHaveBeenCalledOnce();
  });

  it("has its command waited for and not started again", async () => {
    job.machine = [processOf(LEADER)];
    leaveUnanswered(table.startOf, 2);
    sleep.mockImplementation(async (ms) => {
      if (ms === PAUSE_MS) return;
      writeWhole(job.inFolder("result.json"), { exitCode: 0, timedOut: false });
      job.takeAway(LEADER);
    });
    const spec = { program: "never-run", args: [], cwd: job.root, env: {}, timeoutMs: 1 };
    expect(await runCommand(job.dir, spec)).toEqual({ exitCode: 0, timedOut: false });
    expect(readdirSync(job.dir)).not.toContain("command.json");
  });
});

describe("an ending in the middle of which a look says nothing", () => {
  it.each(EVERY_LOOK.flatMap((look) => EVERY_ENDING.map((ending) => ({ ...look, ...ending }))))(
    "goes on to its end when it was the look at $what, asked by $by",
    async ({ asked, end }) => {
      job.machine = [marked(101, { group: LEADER }), marked(301), processOf(400)];
      leaveUnanswered(asked, 4);
      await end(job.dir);
      expect(job.pidsLeft()).toEqual([400]);
      expect(counts()).toEqual([{ start: MARK, count: 1 }]);
      expect(pausesWithoutAnswer()).toHaveLength(4);
    },
  );

  it("ends the job as a whole when it lives, once a look says so", async () => {
    job.machine = [processOf(LEADER), marked(301), processOf(400)];
    for (const { asked } of EVERY_LOOK) leaveUnanswered(asked, 1);
    await endJobForNow(job.dir);
    expect(table.killGroup).toHaveBeenCalledWith(LEADER);
    expect(job.pidsLeft()).toEqual([400]);
  });

  it("signals nothing and writes nothing before there is an answer", async () => {
    job.machine = [processOf(LEADER), marked(301)];
    const folderBefore = readdirSync(job.dir);
    leaveUnanswered(table.startOf, 3);
    sleep.mockImplementation(async (ms) => {
      if (ms !== PAUSE_MS) return;
      expect(allSignals()).toEqual([]);
      expect(readdirSync(job.dir)).toEqual(folderBefore);
    });
    await reapJob(job.dir);
    expect(job.pidsLeft()).toEqual([]);
  });

  it("does not count the time without an answer against the limit of the processes that do not end", async () => {
    job.machine = [marked(301)];
    table.kill.mockReturnValueOnce(true);
    for (let look = 0; look < 2; look++) {
      looks.listMarkedProcesses.mockImplementationOnce(async () => {
        vi.setSystemTime(Date.now() + FAR_MORE_THAN_THE_LIMIT_MS);
        throw NO_ANSWER;
      });
    }
    await reapJob(job.dir);
    expect(signalled()).toEqual([301, 301]);
    expect(counts()).toEqual([{ start: MARK, count: 1 }]);
  });

  it("still fails when what was signalled does not end, naming the last ones that a look found", async () => {
    job.machine = [marked(301)];
    table.kill.mockReturnValue(true);
    sleep.mockImplementation(async (ms) => {
      if (ms !== PAUSE_MS) leaveUnanswered(looks.listMarkedProcesses, 1);
      vi.setSystemTime(Date.now() + ms);
    });
    await expect(reapJob(job.dir)).rejects.toThrow(
      new Error(
        `Processes of the job in ${job.dir} may be left. The last ones known: 301. Error: They do not end.`,
      ),
    );
  });

  it("names the last ones that a look found when a look without an answer comes before the one that fails", async () => {
    job.machine = [marked(301)];
    table.kill.mockReturnValue(true);
    const unreadable = new Error("EISDIR: illegal operation on a directory");
    looks.listMarkedProcesses
      .mockResolvedValueOnce(job.machine)
      .mockRejectedValueOnce(NO_ANSWER)
      .mockRejectedValueOnce(unreadable);
    await expect(reapJob(job.dir)).rejects.toThrow(
      new Error(`Processes of the job in ${job.dir} may be left. The last ones known: 301. ${unreadable}`),
    );
  });

  it("is waited for by the start that comes next, which then starts", async () => {
    job.machine = [marked(301)];
    leaveUnanswered(table.startOf, 2);
    leaveUnanswered(looks.listMarkedProcesses, 2);
    await expect(startJob(job.dir, { program: join(job.root, "missing"), args: [] })).rejects.toThrow(
      "ENOENT",
    );
    expect(job.pidsLeft()).toEqual([]);
  });
});

describe("a job that is gone", () => {
  it("is told lost by two looks that are answered, and the ones that are not count for nothing", async () => {
    leaveUnanswered(table.startOf, 2);
    table.startOf.mockResolvedValueOnce(undefined);
    leaveUnanswered(table.startOf, 1);
    expect(await inspectJob(job.dir)).toEqual({ state: "lost" });
    expect(sleep.mock.calls).toEqual([[PAUSE_MS], [PAUSE_MS], [PAUSE_BEFORE_SECOND_LOOK_MS], [PAUSE_MS]]);
    expect(table.startOf).toHaveBeenCalledTimes(5);
    await waitForJob(job.dir);
    expect(await lostStartsOfFolder(job.dir)).toMatchObject([{ start: MARK, ending: { kind: "not_known" } }]);
  });

  it("is told lost with no look at a process when it never named itself", async () => {
    rmSync(job.inFolder("job.json"));
    utimesSync(job.inFolder("spawned"), new Date(0), new Date(0));
    expect(await inspectJob(job.dir)).toEqual({ state: "lost" });
    expect(table.startOf).not.toHaveBeenCalled();
  });
});
