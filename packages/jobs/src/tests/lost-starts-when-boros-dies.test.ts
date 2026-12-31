import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { reapJob, startJob, waitForJob } from "../control.ts";
import { endProcessesLeftByEndedJobs } from "../index.ts";
import { writeWhole } from "../job-files.ts";
import { looksKeptInFolder } from "../looks-kept.ts";
import { lostStartsKeptInFolder } from "../lost-starts.ts";
import { LIFE_OF_LOST_JOB, leaveSignsOfLife } from "../testing/lost-jobs.ts";
import {
  jobOnMachineInMemory,
  LEADER,
  MARK,
  marked,
  record,
  SAID_GONE,
  sleep,
} from "../testing/machine-in-memory.ts";
import { skipOnlyTheLongPause } from "../testing/played-jobs.ts";

const life = vi.hoisted(() => ({
  changesLeft: Number.POSITIVE_INFINITY,
  dieBeforeChange(): void {
    this.changesLeft -= 1;
    if (this.changesLeft < 0) throw new Error("boros died");
  },
}));

vi.mock("node:fs", async (actual) => {
  const real = await actual<typeof import("node:fs")>();
  return {
    ...real,
    renameSync: (from: string, to: string) => {
      life.dieBeforeChange();
      real.renameSync(from, to);
    },
    rmSync: (path: string, options: object) => {
      life.dieBeforeChange();
      real.rmSync(path, options);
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
const NO_ID = "";
const recordsOfFirst = () =>
  lostStartsKeptInFolder(job.dir).filter(({ start }) => start === MARK || start === NO_ID);

async function diesAfterChanges(changes: number, work: () => Promise<unknown>): Promise<boolean> {
  life.changesLeft = changes;
  try {
    await work();
    return false;
  } catch (error) {
    expect(String(error)).toContain("boros died");
    return true;
  } finally {
    life.changesLeft = Number.POSITIVE_INFINITY;
  }
}

async function atEachDeath(
  prepare: () => void,
  work: () => Promise<unknown>,
  thenLook: () => Promise<void>,
): Promise<number> {
  for (let changes = 0; ; changes += 1) {
    job.tearDown();
    job.setUp();
    sleep.mockImplementation(skipOnlyTheLongPause);
    prepare();
    const isDead = await diesAfterChanges(changes, work);
    await thenLook();
    if (!isDead) return changes;
  }
}

const startNext = () => startJob(job.dir, { program: process.execPath, args: ["-e", ""] });

describe("the record of a lost start, when boros dies", () => {
  it("is one and says the same, whichever write boros died before", async () => {
    const leaveRunning = () => {
      leaveSignsOfLife(job.dir);
      job.machine = [marked(LEADER), marked(301)];
    };
    const endJob = () => reapJob(job.dir);
    const changes = await atEachDeath(leaveRunning, endJob, async () => {
      await endJobOrCompleteItsEnding();
      expect(recordsOfFirst()).toEqual([
        { start: MARK, ending: { kind: "ended_by_boros" }, ...LIFE_OF_LOST_JOB },
      ]);
    });
    expect(changes).toBe(4);
  });

  it("is one and says the same, whichever file of it was the last that boros took away", async () => {
    const leaveLost = () => leaveSignsOfLife(job.dir);
    await atEachDeath(leaveLost, startNext, async () => {
      await startNext();
      expect(recordsOfFirst()).toEqual([{ start: MARK, ending: { kind: "not_known" }, ...LIFE_OF_LOST_JOB }]);
    });
  });

  it("is none for a start whose result was the last that boros took away", async () => {
    const leaveEnded = () => {
      job.leaveResult();
      writeWhole(job.inFolder("processes.json"), [record(301)]);
    };
    await atEachDeath(leaveEnded, startNext, async () => {
      await startNext();
      expect(recordsOfFirst()).toEqual([]);
      expect(existsSync(job.inFolder("result.json"))).toBe(false);
      expect(existsSync(job.inFolder("processes.json"))).toBe(false);
    });
  });
});

describe("the looks at a lost start, when boros dies", () => {
  const EARLIER = { start: "an earlier start", looks: [] };
  const gone = expect.objectContaining({ answer: SAID_GONE });

  it("are in one entry of that start, written before all else, whichever write boros died before", async () => {
    const leaveLost = () => {
      leaveSignsOfLife(job.dir);
      writeWhole(job.inFolder("looks.json"), [EARLIER]);
      job.machine = [marked(301)];
    };
    const waitForEnd = () => waitForJob(job.dir);
    const entriesLeftByDead: number[] = [];
    const changes = await atEachDeath(leaveLost, waitForEnd, async () => {
      entriesLeftByDead.push(looksKeptInFolder(job.dir).length);
      expect(await waitForEnd()).toEqual({ state: "lost" });
      expect(looksKeptInFolder(job.dir)).toEqual([EARLIER, { start: MARK, looks: [gone, gone] }]);
      expect(recordsOfFirst()).toEqual([{ start: MARK, ending: { kind: "not_known" }, ...LIFE_OF_LOST_JOB }]);
    });
    expect(entriesLeftByDead).toEqual([1, 2, 2, 2, 2]);
    expect(changes).toBe(["the looks", "what is about to end", "the record", "the ending"].length);
  });
});

async function endJobOrCompleteItsEnding(): Promise<void> {
  if (job.pidsLeft().includes(LEADER)) await reapJob(job.dir);
  else await endProcessesLeftByEndedJobs(join(job.dir, ".."), 1);
}
