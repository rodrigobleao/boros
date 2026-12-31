import { existsSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { PAUSE_BEFORE_SECOND_LOOK_MS } from "../constants.ts";
import { endWhatLostJobLeft, reapJob, startJob, stopJob, waitForJob } from "../control.ts";
import { runCommand } from "../exec.ts";
import { countEndedProcessesOfEachStart, endProcessesLeftByEndedJobs, isUnderWay } from "../index.ts";
import { writeWhole } from "../job-files.ts";
import { lostStartsKeptInFolder } from "../lost-starts.ts";
import {
  jobOnMachineInMemory,
  LEADER,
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

const RESULT = { exitCode: 0, timedOut: false };
const SPEC = { program: "never-run", args: [], cwd: "/", env: {}, timeoutMs: 1 };

const job = jobOnMachineInMemory();
const allSignals = () => [...signalled(), ...table.killGroup.mock.calls.flat()];
const filesOfJob = () => readdirSync(job.dir).toSorted();
const neverStarted = () => ({ program: join(job.root, "missing"), args: [] });

const sayGoneAtNextLooks = (looksAtLeader: number) => {
  for (let look = 0; look < looksAtLeader; look++) table.startOf.mockResolvedValueOnce(undefined);
};

const leaveLivingJob = () => {
  const inGroup = processOf(101, { parent: LEADER, group: LEADER });
  job.machine = [processOf(LEADER), inGroup, marked(301, { parent: LEADER })];
  return { machine: job.machine, files: filesOfJob() };
};

const endWithResultAtShortPause = (seen: unknown[]) => {
  sleep.mockImplementation(async (ms) => {
    vi.setSystemTime(Date.now() + ms);
    if (ms === PAUSE_BEFORE_SECOND_LOOK_MS || existsSync(job.inFolder("result.json"))) return;
    seen.push(...allSignals(), filesOfJob());
    writeWhole(job.inFolder("result.json"), RESULT);
    job.takeAway(LEADER);
  });
};

const LOOKS_THAT_JUDGE = 2;

describe("a living job that every look but the one of the ending took for gone", () => {
  it("is waited for until its own result", async () => {
    const { files } = leaveLivingJob();
    sayGoneAtNextLooks(LOOKS_THAT_JUDGE);
    const seen: unknown[] = [];
    endWithResultAtShortPause(seen);
    expect(await waitForJob(job.dir)).toEqual({ state: "ended", result: RESULT });
    expect(seen).toEqual([files]);
    expect(lostStartsKeptInFolder(job.dir)).toEqual([]);
  });

  it("has nothing started over it, and its result is that of the command that was asked for", async () => {
    const { files } = leaveLivingJob();
    sayGoneAtNextLooks(LOOKS_THAT_JUDGE);
    const seen: unknown[] = [];
    endWithResultAtShortPause(seen);
    const makeFolderReady = vi.fn();
    expect(await runCommand(job.dir, { ...SPEC, makeFolderReady })).toEqual(RESULT);
    expect(seen).toEqual([["command.json", ...files].toSorted()]);
    expect(makeFolderReady).not.toHaveBeenCalled();
    expect(lostStartsKeptInFolder(job.dir)).toEqual([]);
  });

  it.each([
    {
      by: "whoever starts a job in its folder",
      looksBefore: 0,
      end: () => startJob(job.dir, neverStarted()),
    },
    {
      by: "whoever ends what ended jobs left",
      looksBefore: 2,
      end: () => endProcessesLeftByEndedJobs(job.root, 1),
    },
    {
      by: "whoever takes away what belongs to it",
      looksBefore: LOOKS_THAT_JUDGE,
      end: async () => {
        expect(await isUnderWay(job.dir)).toBe(false);
        expect(await endWhatLostJobLeft(job.dir)).toBe("leader_is_alive");
      },
    },
  ])("is left as it is by $by", async ({ looksBefore, end }) => {
    const before = leaveLivingJob();
    job.leaveLeaderOutOfNextList();
    sayGoneAtNextLooks(looksBefore);
    await end();
    expect(allSignals()).toEqual([]);
    expect(job.machine).toEqual(before.machine);
    expect(filesOfJob()).toEqual(before.files);
  });

  it("is left as it is by whoever ends what ended jobs left when nothing else of it is listed", async () => {
    job.machine = [processOf(LEADER)];
    const files = filesOfJob();
    job.leaveLeaderOutOfNextList();
    sayGoneAtNextLooks(1);
    expect(await endProcessesLeftByEndedJobs(job.root, 1)).toEqual([]);
    expect(filesOfJob()).toEqual(files);
  });

  it("is looked at until there is an answer when nothing else of it is listed", async () => {
    job.machine = [processOf(LEADER)];
    const files = filesOfJob();
    job.leaveLeaderOutOfNextList();
    sayGoneAtNextLooks(1);
    table.startOf.mockRejectedValueOnce(NO_ANSWER);
    expect(await endProcessesLeftByEndedJobs(job.root, 1)).toEqual([]);
    expect(filesOfJob()).toEqual(files);
  });
});

describe("a living job that only a later round of the ending finds alive", () => {
  const giveNoAnswerInFirstRound = (looksBefore: number) => {
    job.leaveLeaderOutOfNextList();
    sayGoneAtNextLooks(looksBefore + 1);
    table.membersOf.mockRejectedValueOnce(NO_ANSWER);
  };

  it("is waited for until its own result", async () => {
    const { files } = leaveLivingJob();
    giveNoAnswerInFirstRound(LOOKS_THAT_JUDGE);
    const seen: unknown[] = [];
    sleep.mockImplementation(async (ms) => {
      vi.setSystemTime(Date.now() + ms);
      if (table.membersOf.mock.calls.length === 0 || seen.length === 2) return;
      seen.push([allSignals(), filesOfJob()]);
      if (seen.length === 1) return;
      writeWhole(job.inFolder("result.json"), RESULT);
      job.takeAway(LEADER);
    });
    expect(await waitForJob(job.dir)).toEqual({ state: "ended", result: RESULT });
    expect(seen).toEqual([
      [[], [...files, "looks.json"].toSorted()],
      [[], files],
    ]);
    expect(filesOfJob()).toEqual([...files, "endings.json", "result.json"].toSorted());
    expect(table.killGroup).not.toHaveBeenCalled();
    expect(lostStartsKeptInFolder(job.dir)).toEqual([]);
  });

  it.each([
    { by: "whoever starts a job", looksBefore: 0, end: () => startJob(job.dir, neverStarted()) },
    {
      by: "whoever ends what ended jobs left",
      looksBefore: 2,
      end: () => endProcessesLeftByEndedJobs(job.root, 1),
    },
    { by: "whoever takes away what belongs to it", looksBefore: 0, end: () => endWhatLostJobLeft(job.dir) },
  ])("is not signalled and not recorded by $by", async ({ looksBefore, end }) => {
    const before = leaveLivingJob();
    giveNoAnswerInFirstRound(looksBefore);
    await end();
    expect(table.membersOf).toHaveBeenCalledOnce();
    expect(allSignals()).toEqual([]);
    expect(job.machine).toEqual(before.machine);
    expect(filesOfJob()).toEqual(before.files);
  });

  it("has no complete ending and no word that it was ended, though the round before ended a process of it", async () => {
    job.machine = [processOf(LEADER), marked(301), marked(302)];
    looks.listMarkedProcesses.mockResolvedValueOnce([marked(301)]);
    table.membersOf.mockResolvedValueOnce([]);
    sayGoneAtNextLooks(1);
    expect(await endWhatLostJobLeft(job.dir)).toBe("leader_is_alive");
    expect(job.pidsLeft()).toEqual([LEADER, 302]);
    expect(job.endingsKept()).toEqual([{ start: MARK, processes: [record(301)], isComplete: false }]);
    expect(countEndedProcessesOfEachStart(job.dir)).toEqual([]);
    expect(lostStartsKeptInFolder(job.dir)).toEqual([]);
  });
});

describe("a living job that a list shows after a look took it for gone", () => {
  it("is alive when it is in the list of its group and a second look agrees", async () => {
    const before = leaveLivingJob();
    sayGoneAtNextLooks(1);
    expect(await endWhatLostJobLeft(job.dir)).toBe("leader_is_alive");
    expect(looks.listMarkedProcesses).not.toHaveBeenCalled();
    expect(job.machine).toEqual(before.machine);
    expect(filesOfJob()).toEqual(before.files);
  });

  it("is alive when it is in the list of the marks, whatever the looks say", async () => {
    job.machine = [processOf(1), processOf(LEADER), marked(301)];
    const before = { machine: job.machine, files: filesOfJob() };
    table.startOf.mockResolvedValue(undefined);
    expect(await endWhatLostJobLeft(job.dir)).toBe("leader_is_alive");
    expect(job.machine).toEqual(before.machine);
    expect(filesOfJob()).toEqual(before.files);
  });

  it("is another program when its start is another, which is not signalled while the rest is ended", async () => {
    const another = processOf(LEADER, { startedAt: "tick 9999" });
    job.machine = [another, processOf(101, { group: LEADER }), marked(301)];
    expect(await waitForJob(job.dir)).toEqual({ state: "lost" });
    expect(job.machine).toEqual([another]);
    expect(countEndedProcessesOfEachStart(job.dir)).toEqual([{ start: MARK, count: 1 }]);
    expect(lostStartsKeptInFolder(job.dir)).toHaveLength(1);
  });
});

describe("what is answered of the ending when no leader is alive", () => {
  it("is that nothing is left once what a lost job left was ended", async () => {
    job.machine = [processOf(101, { group: LEADER }), marked(301)];
    expect(await endWhatLostJobLeft(job.dir)).toBe("nothing_left");
    expect(job.pidsLeft()).toEqual([]);
    expect(countEndedProcessesOfEachStart(job.dir)).toEqual([{ start: MARK, count: 1 }]);
  });

  it("is that nothing is left only once no process of its group is, though the first signal ended none", async () => {
    job.machine = [processOf(101, { group: LEADER })];
    table.kill.mockReturnValueOnce(true);
    expect(await endWhatLostJobLeft(job.dir)).toBe("nothing_left");
    expect(signalled()).toEqual([101, 101]);
    expect(job.pidsLeft()).toEqual([]);
  });

  it("is that nothing is left, with no look and no signal, when the job has yet to name itself", async () => {
    rmSync(job.inFolder("job.json"));
    job.machine = [marked(301)];
    expect(await endWhatLostJobLeft(job.dir)).toBe("nothing_left");
    expect(looks.listMarkedProcesses).not.toHaveBeenCalled();
    expect(job.pidsLeft()).toEqual([301]);
  });
});

describe("a job that leaves its result while what it left is being ended", () => {
  const leaveResultDuringEnding = () => {
    looks.listMarkedProcesses.mockImplementationOnce(async () => {
      writeWhole(job.inFolder("result.json"), RESULT);
      return [];
    });
  };

  it("is answered with that result", async () => {
    leaveResultDuringEnding();
    expect(await waitForJob(job.dir)).toEqual({ state: "ended", result: RESULT });
    expect(lostStartsKeptInFolder(job.dir)).toEqual([]);
  });

  it("is not started again", async () => {
    leaveResultDuringEnding();
    expect(await runCommand(job.dir, SPEC)).toEqual(RESULT);
  });
});

describe("a living job that is ended on purpose", () => {
  it.each([
    { by: "whoever stops boros", end: () => reapJob(job.dir), ending: [{ kind: "ended_by_boros" }] },
    { by: "whoever stops it for good", end: () => stopJob(job.dir, 0), ending: [] },
  ])("is ended with its group and with what is outside it, by $by", async ({ end, ending }) => {
    leaveLivingJob();
    await end();
    expect(table.killGroup).toHaveBeenCalledExactlyOnceWith(LEADER);
    expect(signalled()).toEqual([301]);
    expect(job.pidsLeft()).toEqual([]);
    expect(countEndedProcessesOfEachStart(job.dir)).toEqual([{ start: MARK, count: 1 }]);
    expect(lostStartsKeptInFolder(job.dir).map((lost) => lost.ending)).toEqual(ending);
  });
});
