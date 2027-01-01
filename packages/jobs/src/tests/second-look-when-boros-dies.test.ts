import { readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { PAUSE_BEFORE_SECOND_LOOK_MS } from "../constants.ts";
import { endWhatLostJobLeft, startJob, waitForJob } from "../control.ts";
import { countEndedProcessesOfEachStart, endProcessesLeftByEndedJobs } from "../index.ts";
import { lostStartsKeptInFolder } from "../lost-starts.ts";
import { LIFE_OF_LOST_JOB, leaveSignsOfLife } from "../testing/lost-jobs.ts";
import {
  ENDED,
  jobOnMachineInMemory,
  LEADER,
  looks,
  MARK,
  marked,
  processOf,
  signalled,
  sleep,
  table,
} from "../testing/machine-in-memory.ts";
import { inspectJob } from "../where-job-is.ts";

const life = vi.hoisted(() => ({
  momentsLeft: Number.POSITIVE_INFINITY,
  dieAtLastMoment(): void {
    this.momentsLeft -= 1;
    if (this.momentsLeft < 0) throw new Error("boros died");
  },
}));

vi.mock("node:fs", async (actual) => {
  const real = await actual<typeof import("node:fs")>();
  return {
    ...real,
    renameSync: (from: string, to: string) => {
      life.dieAtLastMoment();
      real.renameSync(from, to);
      life.dieAtLastMoment();
    },
  };
});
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
const allSignals = () => [...signalled(), ...table.killGroup.mock.calls.flat()];
const filesOfJob = () => readdirSync(job.dir).toSorted();
const filesBesidesDrafts = () => filesOfJob().filter((name) => !name.endsWith(".tmp"));

function makeEveryCallMortal(): void {
  for (const call of [...Object.values(table), ...Object.values(looks), sleep]) {
    if ([table.kill, table.killGroup, table.askAboutProcess].includes(call)) continue;
    const answer = call.getMockImplementation();
    call.mockImplementation(async (...asked) => {
      life.dieAtLastMoment();
      const answered = await answer?.(...asked);
      life.dieAtLastMoment();
      return answered;
    });
  }
}

type Work = () => Promise<unknown>;

const waitForThisJob: Work = () => waitForJob(job.dir);

async function diesDuringWork(moments: number, work: Work): Promise<boolean> {
  life.momentsLeft = moments;
  try {
    await work();
    return false;
  } catch (error) {
    expect(String(error)).toContain("boros died");
    return true;
  } finally {
    life.momentsLeft = Number.POSITIVE_INFINITY;
  }
}

async function atEachDeath(
  prepare: () => void,
  thenLook: (isDead: boolean) => Promise<void>,
  work = waitForThisJob,
): Promise<number> {
  for (let moments = 0; ; moments += 1) {
    job.tearDown();
    job.setUp();
    prepare();
    makeEveryCallMortal();
    const isDead = await diesDuringWork(moments, work);
    await thenLook(isDead);
    if (!isDead) return moments;
  }
}

const DEATHS_AT_EACH_CALL = 2;

const LOST_ONCE = { start: MARK, ending: { kind: "not_known" }, ...LIFE_OF_LOST_JOB };

describe("a job that is waited for, when boros dies before or after a call", () => {
  it.each([
    { next: "waits for it", ask: () => waitForJob(job.dir), answer: { state: "lost" } },
    {
      next: "ends what ended jobs left",
      ask: () => endProcessesLeftByEndedJobs(job.root, 1),
      answer: [
        { kind: "lost", folder: expect.any(String), start: MARK, lost: LOST_ONCE },
        { kind: "ended", folder: expect.any(String), start: MARK, count: 1 },
      ],
    },
  ])(
    "is told lost by the next boros that $next, with what it left ended and one record kept",
    async (one) => {
      const leaveLost = () => {
        leaveSignsOfLife(job.dir);
        job.machine = [marked(301), processOf(400)];
      };
      const moments = await atEachDeath(leaveLost, async () => {
        expect(await one.ask()).toEqual(one.answer);
        expect(await inspectJob(job.dir)).toEqual({ state: "lost" });
        expect(job.pidsLeft()).toEqual([400]);
        expect(lostStartsKeptInFolder(job.dir)).toEqual([LOST_ONCE]);
        expect(countEndedProcessesOfEachStart(job.dir)).toEqual([{ start: MARK, count: 1 }]);
      });
      const looksAtLeader = ["first", "second", "as its group is ended", "again, until nothing is left"];
      const looksAtMachine = ["group", "marks", "what was found", "group again", "marks again"];
      const pauses = ["between the two looks", "after the signal"];
      const writes = ["the looks", "what is about to end", "the record", "that the ending is complete"];
      const calls = [looksAtLeader, looksAtMachine, pauses, writes].flat();
      expect(moments).toBe(DEATHS_AT_EACH_CALL * calls.length);
    },
  );

  it("is found running by the next boros, and was not signalled, when it lives and the first look was wrong", async () => {
    const files: string[][] = [];
    let deathsWhileAlive = 0;
    const leaveAlive = () => {
      job.machine = [processOf(LEADER), marked(301)];
      files.push(filesOfJob());
      let looksMade = 0;
      table.startOf.mockImplementation(async () => {
        looksMade += 1;
        if (looksMade === 1) return undefined;
        if (looksMade === 4) writeFileSync(job.inFolder("result.json"), JSON.stringify(ENDED.result));
        return `tick ${LEADER}`;
      });
    };
    await atEachDeath(leaveAlive, async (isDead) => {
      if (!isDead || filesOfJob().includes("result.json")) return;
      deathsWhileAlive += 1;
      expect(allSignals()).toEqual([]);
      expect(filesOfJob()).toEqual(files.at(-1));
      table.startOf.mockResolvedValueOnce(undefined).mockResolvedValueOnce(`tick ${LEADER}`);
      expect(await inspectJob(job.dir)).toEqual({ state: "running", pid: LEADER });
      expect(job.pidsLeft()).toEqual([LEADER, 301]);
    });
    const callsBeforeResult = ["look", "long pause", "look", "pause", "look", "pause"];
    expect(deathsWhileAlive).toBe(DEATHS_AT_EACH_CALL * callsBeforeResult.length + 1);
    expect(await inspectJob(job.dir)).toEqual(ENDED);
  });
});

async function endWhatJobsLeftOrDie(): Promise<void> {
  for (const left of await endProcessesLeftByEndedJobs(job.root, 1))
    if (left.kind === "failed") throw new Error(left.why);
}

const endingsOfLostJob = [
  {
    by: "it was ending what ended jobs left",
    end: endWhatJobsLeftOrDie,
    looksThatJudge: 2,
    calls: [
      ...["groups", "marks", "long pause", "second look", "the looks"],
      ...["look before the ending", "the looks again", "look of the ending"],
    ],
  },
  {
    by: "it was about to take away what belongs to the job",
    end: () => endWhatLostJobLeft(job.dir),
    looksThatJudge: 0,
    calls: ["look of the ending"],
  },
];

const startThatFindsLostJob = {
  by: "it was about to start a job in the folder",
  end: () => startJob(job.dir, { program: join(job.root, "missing"), args: [] }),
  looksThatJudge: 0,
  calls: ["look of the ending"],
};

describe("a living job that only the ending finds alive, when boros dies before or after a call", () => {
  const leaveLivingJobTakenForGone = (looksThatJudge: number) => {
    job.machine = [processOf(LEADER), processOf(101, { group: LEADER }), marked(301)];
    let looksMade = 0;
    table.startOf.mockImplementation(async () => {
      looksMade += 1;
      return looksMade > looksThatJudge && job.pidsLeft().includes(LEADER) ? `tick ${LEADER}` : undefined;
    });
    looks.listMarkedProcesses.mockImplementation(async () => job.machine.filter(({ pid }) => pid !== LEADER));
  };

  const expectJobToRunUntouched = async () => {
    expect(allSignals()).toEqual([]);
    expect(filesBesidesDrafts().filter((name) => name !== "looks.json")).toEqual(["job.json", "spawned"]);
    table.startOf.mockReset().mockResolvedValue(`tick ${LEADER}`);
    expect(await inspectJob(job.dir)).toEqual({ state: "running", pid: LEADER });
    expect(filesBesidesDrafts()).toEqual(["job.json", "spawned"]);
    expect(job.pidsLeft()).toEqual([LEADER, 101, 301]);
  };

  it.each([...endingsOfLostJob, startThatFindsLostJob])(
    "is found running by the next boros, unsignalled and with no record of a loss, when $by",
    async ({ end, looksThatJudge, calls }) => {
      const prepare = () => leaveLivingJobTakenForGone(looksThatJudge);
      expect(await atEachDeath(prepare, expectJobToRunUntouched, end)).toBe(
        DEATHS_AT_EACH_CALL * calls.length,
      );
    },
  );

  it("is found running by the next boros, unsignalled and with no record of a loss, when it was waited for", async () => {
    let deathsWhileAlive = 0;
    const prepare = () => {
      leaveLivingJobTakenForGone(2);
      sleep.mockImplementation(async (ms) => {
        vi.setSystemTime(Date.now() + ms);
        if (ms === PAUSE_BEFORE_SECOND_LOOK_MS) return;
        writeFileSync(job.inFolder("result.json"), JSON.stringify(ENDED.result));
        job.takeAway(LEADER);
      });
    };
    await atEachDeath(prepare, async () => {
      if (filesOfJob().includes("result.json")) return;
      deathsWhileAlive += 1;
      await expectJobToRunUntouched();
    });
    const callsBeforeResult = ["look", "long pause", "look", "the looks", "look of the ending", "pause"];
    expect(deathsWhileAlive).toBe(DEATHS_AT_EACH_CALL * callsBeforeResult.length - 1);
    expect(await inspectJob(job.dir)).toEqual(ENDED);
  });
});

describe("a job that is gone, when boros dies before or after a call of another ending", () => {
  it.each(endingsOfLostJob)(
    "is told lost once, with what it left ended, by the next boros, when $by",
    async ({ end }) => {
      const leaveLost = () => {
        leaveSignsOfLife(job.dir);
        job.machine = [marked(301), processOf(400)];
      };
      await atEachDeath(
        leaveLost,
        async () => {
          await waitForJob(job.dir);
          expect(job.pidsLeft()).toEqual([400]);
          const ofThisStart = lostStartsKeptInFolder(job.dir).filter(({ start }) => start === MARK);
          expect(ofThisStart).toEqual([{ start: MARK, ending: { kind: "not_known" }, ...LIFE_OF_LOST_JOB }]);
        },
        end,
      );
    },
  );
});
