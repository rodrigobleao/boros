import { readdirSync, writeFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { waitForJob } from "../control.ts";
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

function makeEveryCallMortal(): void {
  for (const call of [table.startOf, looks.listMarkedProcesses, looks.listLivingProcesses, sleep]) {
    const answer = call.getMockImplementation();
    call.mockImplementation(async (...asked) => {
      life.dieAtLastMoment();
      const answered = await answer?.(...asked);
      life.dieAtLastMoment();
      return answered;
    });
  }
}

async function diesWhileItWaits(moments: number): Promise<boolean> {
  life.momentsLeft = moments;
  try {
    await waitForJob(job.dir);
    return false;
  } catch (error) {
    expect(String(error)).toContain("boros died");
    return true;
  } finally {
    life.momentsLeft = Number.POSITIVE_INFINITY;
  }
}

async function atEachDeath(prepare: () => void, thenLook: (isDead: boolean) => Promise<void>) {
  for (let moments = 0; ; moments += 1) {
    job.tearDown();
    job.setUp();
    prepare();
    makeEveryCallMortal();
    const isDead = await diesWhileItWaits(moments);
    await thenLook(isDead);
    if (!isDead) return moments;
  }
}

describe("a job that is waited for, when boros dies before or after a call", () => {
  const DEATHS_AT_EACH_CALL = 2;

  it.each([
    { next: "waits for it", ask: () => waitForJob(job.dir), answer: { state: "lost" } },
    {
      next: "ends what ended jobs left",
      ask: () => endProcessesLeftByEndedJobs(job.root, 1),
      answer: [{ kind: "ended", folder: expect.any(String), start: MARK, count: 1 }],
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
        expect(lostStartsKeptInFolder(job.dir)).toEqual([
          { start: MARK, ending: { kind: "not_known" }, ...LIFE_OF_LOST_JOB },
        ]);
        expect(countEndedProcessesOfEachStart(job.dir)).toEqual([{ start: MARK, count: 1 }]);
      });
      const looksAtLeader = ["first", "second", "as its group is ended", "again, until nothing is left"];
      const looksAtMachine = ["marks", "what was found", "marks again"];
      const pauses = ["between the two looks", "after the signal"];
      const writes = ["what is about to end", "the record", "that the ending is complete"];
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
