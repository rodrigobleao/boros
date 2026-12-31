import {
  closeSync,
  existsSync,
  openSync,
  readdirSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { HEARTBEAT_MS, LONGEST_OUTPUT_END_BYTES } from "../constants.ts";
import { endJobForNow, markStopped, reapJob, stopJob, waitForJob } from "../control.ts";
import { emptyFolderButForEndings, endProcessesLeftByEndedJobs, lostStartsOfFolder } from "../index.ts";
import { writeWhole } from "../job-files.ts";
import { readEndOfOutput } from "../output-end.ts";
import {
  LIFE_OF_LOST_JOB,
  leaveOutputOfStart,
  leaveSignsOfLife,
  lostStartsWrittenIn,
} from "../testing/lost-jobs.ts";
import {
  jobOnMachineInMemory,
  LEADER,
  looks,
  MARK,
  marked,
  processOf,
  record,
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
const lostStarts = () => lostStartsOfFolder(job.dir);
const NOT_KNOWN = { kind: "not_known" };
const ENDED_BY_BOROS = { kind: "ended_by_boros" };
const endingsTold = async () => (await lostStarts()).map(({ ending }) => ending);
const hasRecord = () => existsSync(job.inFolder("lost.json"));

describe("a start that was lost with nobody there to hear its exit", () => {
  const lost = { start: MARK, ending: NOT_KNOWN, ...LIFE_OF_LOST_JOB, outputEnd: "half way\n" };

  it("is told as not known, with when it was last alive, how long it ran and what it printed", async () => {
    leaveSignsOfLife(job.dir);
    leaveOutputOfStart(job.dir, MARK, "of an earlier start\n", "half way\n");

    expect(await lostStarts()).toEqual([lost]);
    expect(hasRecord()).toBe(false);

    await waitForJob(job.dir);
    expect(lostStartsWrittenIn(job.dir)).toEqual([lost]);
    expect(await lostStarts()).toEqual([lost]);
    expect(statSync(job.inFolder("lost.json")).mode & 0o777).toBe(0o600);
  });

  it("is kept once, and does not change, when more is seen later and when two ask at once", async () => {
    leaveSignsOfLife(job.dir);
    leaveOutputOfStart(job.dir, MARK, "", "half way\n");
    await Promise.all([reapJob(job.dir), waitForJob(job.dir)]);
    rmSync(job.inFolder("endings.json"));
    leaveSignsOfLife(job.dir, new Date("2026-12-24T11:00:00Z"));
    writeFileSync(job.inFolder("output.log"), "something else");
    await reapJob(job.dir);
    expect(await lostStarts()).toEqual([lost]);
  });

  it("is told without a time that no file shows, and never as zero", async () => {
    leaveSignsOfLife(job.dir, new Date("2026-12-24T09:59:59.999Z"));
    expect(await lostStarts()).toEqual([
      { start: MARK, ending: NOT_KNOWN, lastAliveAtMs: Date.UTC(2026, 11, 24, 9, 59, 59, 999) },
    ]);
  });

  it("is told with a length of zero when it was last alive as it was spawned", async () => {
    leaveSignsOfLife(job.dir, new Date("2026-12-24T10:00:00Z"));
    expect(await lostStarts()).toMatchObject([{ ranForMs: 0 }]);
  });

  it("is not known though the job itself told the code that it was about to exit with", async () => {
    writeWhole(job.inFolder("exit.json"), { start: MARK, exitCode: 7 });
    expect(await endingsTold()).toEqual([NOT_KNOWN]);
  });

  it("is told with no sign of life when the job ended before it named itself", async () => {
    writeWhole(job.inFolder("job.json"), { pid: LEADER, startedAt: "ended before naming itself" });
    expect(await lostStarts()).toEqual([{ start: MARK, ending: NOT_KNOWN }]);
  });

  it("stays when the folder starts again and when it is emptied, before the start that is lost next", async () => {
    await reapJob(job.dir);
    const first = await lostStarts();
    job.startAgainInFolder("77dd-second", 500);
    job.machine = [processOf(500)];
    expect(await lostStarts()).toEqual(first);
    job.machine = [];
    await reapJob(job.dir);
    expect((await lostStarts()).map(({ start }) => start)).toEqual([MARK, "77dd-second"]);

    emptyFolderButForEndings(job.dir);
    expect(readdirSync(job.dir).toSorted()).toEqual(["endings.json", "looks.json", "lost.json"]);
    expect((await lostStarts()).map(({ start }) => start)).toEqual([MARK, "77dd-second"]);
  });
});

describe("the end of what a lost start printed", () => {
  const printed = async (text: string) => {
    leaveOutputOfStart(job.dir, MARK, "of an earlier start", text);
    return (await lostStarts()).map(({ outputEnd }) => outputEnd);
  };
  const LONGEST = "a".repeat(LONGEST_OUTPUT_END_BYTES);

  it.each([
    { what: "nothing when it printed nothing", text: "", told: "" },
    { what: "all of it when it is as long as the limit", text: LONGEST, told: LONGEST },
    { what: "its last bytes when it is one byte longer", text: `b${LONGEST}`, told: LONGEST },
    { what: "without a character that the limit cuts", text: `é${LONGEST.slice(1)}`, told: LONGEST.slice(1) },
    {
      what: "with a character that starts at the limit",
      text: `bé${LONGEST.slice(2)}`,
      told: `é${LONGEST.slice(2)}`,
    },
  ])("is $what", async ({ text, told }) => {
    expect(await printed(text)).toEqual([told]);
  });

  it("is read without leaving the file open", async () => {
    await printed("text");
    const nextFileOpened = () => {
      const file = openSync(job.inFolder("output.log"), "r");
      closeSync(file);
      return file;
    };
    const before = nextFileOpened();
    expect(readEndOfOutput(job.inFolder("output.log"), 0)).toBe("of an earlier starttext");
    expect(nextFileOpened()).toBe(before);
  });

  it("is left out when the output is gone", async () => {
    await printed("text");
    rmSync(job.inFolder("output.log"));
    expect(await lostStarts()).toEqual([expect.not.objectContaining({ outputEnd: expect.anything() })]);
  });
});

describe("a start that boros ended", () => {
  it.each([
    { how: "for now", end: endJobForNow },
    { how: "as it stops", end: reapJob },
  ])("is told so when it was alive and was ended $how", async ({ end }) => {
    job.machine = [marked(LEADER)];
    await end(job.dir);
    expect(await endingsTold()).toEqual([ENDED_BY_BOROS]);
    expect(lostStartsWrittenIn(job.dir)).toMatchObject([{ start: MARK, ending: ENDED_BY_BOROS }]);
  });

  it("is not told so when only what it left running was ended", async () => {
    job.machine = [marked(301), processOf(101, { group: LEADER })];
    await endJobForNow(job.dir);
    expect(await endingsTold()).toEqual([NOT_KNOWN]);
  });

  it.each([
    {
      what: "is told so when it never named itself and was ended by its mark",
      pid: LEADER,
      told: ENDED_BY_BOROS,
    },
    { what: "is not told so when what was ended by its mark is another process", pid: 555, told: NOT_KNOWN },
  ])("$what", async ({ pid, told }) => {
    job.loseBeforeItNamedItself();
    writeWhole(job.inFolder("start.json"), { start: MARK, outputStartsAtByte: 0, pid });
    job.machine = [marked(LEADER), marked(301)];
    await reapJob(job.dir);
    expect(await endingsTold()).toEqual([told]);
  });

  it("is not told as ended by boros when it lived on after a boros that died before it signalled", async () => {
    const endedAt = new Date("2026-12-24T10:57:00Z");
    const leaderEndedAtMs = endedAt.getTime();
    writeWhole(job.inFolder("endings.json"), [
      { start: MARK, processes: [], isComplete: false, leaderEndedAtMs },
    ]);
    leaveSignsOfLife(job.dir, new Date(leaderEndedAtMs + HEARTBEAT_MS));
    expect(await endingsTold()).toEqual([ENDED_BY_BOROS]);
    leaveSignsOfLife(job.dir, new Date(leaderEndedAtMs + HEARTBEAT_MS + 1));
    expect(await endingsTold()).toEqual([NOT_KNOWN]);
  });

  it("leaves no word of it in a folder that was started again meanwhile", async () => {
    job.machine = [marked(LEADER)];
    table.startOf.mockImplementationOnce(async () => {
      job.startAgainInFolder("77dd-second", 500);
      return `tick ${LEADER}`;
    });
    await reapJob(job.dir);
    expect(readdirSync(job.dir).toSorted()).toEqual(["job.json", "spawned"]);
  });
});

describe("what is not kept as lost", () => {
  it("is a job that left a result", async () => {
    job.leaveResult();
    await reapJob(job.dir);
    expect(await lostStarts()).toEqual([]);
    expect(hasRecord()).toBe(false);
  });

  it("is a job that was told to stop for good, by its own mark or by one it shares", async () => {
    job.machine = [marked(LEADER)];
    await stopJob(job.dir, 0);
    expect(await lostStarts()).toEqual([]);

    rmSync(job.inFolder("stopped"));
    const round = job.inFolder("round");
    const sharedStop = job.inFolder("round/stopped");
    writeWhole(job.inFolder("start.json"), { start: MARK, outputStartsAtByte: 0, sharedStop });
    markStopped(round);
    expect(await lostStarts()).toEqual([]);
    expect(hasRecord()).toBe(false);
  });

  it("is a job that is running, one that is starting, and a folder where nothing ran", async () => {
    job.machine = [marked(LEADER)];
    expect(await lostStarts()).toEqual([]);
    rmSync(job.inFolder("job.json"));
    expect(await lostStarts()).toEqual([]);
    rmSync(job.inFolder("spawned"));
    expect(await lostStarts()).toEqual([]);
  });
});

describe("a lost job that nobody waited for", () => {
  const lookForWhatIsLeft = () => endProcessesLeftByEndedJobs(job.root, 1);

  it.each([
    { what: "left nothing running", left: [] },
    { what: "left a process running", left: [marked(301)] },
  ])("is kept when it is found over and $what", async ({ left }) => {
    leaveSignsOfLife(job.dir);
    job.machine = left;
    await lookForWhatIsLeft();
    expect(lostStartsWrittenIn(job.dir)).toEqual([{ start: MARK, ending: NOT_KNOWN, ...LIFE_OF_LOST_JOB }]);
  });

  it("is not kept by that look when an older boros had completed its ending", async () => {
    writeWhole(job.inFolder("endings.json"), [{ start: MARK, processes: [record(301)], isComplete: true }]);
    await lookForWhatIsLeft();
    expect(hasRecord()).toBe(false);
  });

  it("is not kept when the job named itself while the machine was being listed", async () => {
    job.loseBeforeItNamedItself();
    looks.listMarkedProcesses.mockImplementationOnce(async () => {
      writeWhole(job.inFolder("job.json"), record(LEADER));
      return [];
    });
    await lookForWhatIsLeft();
    expect(hasRecord()).toBe(false);
  });
});

describe("the lost start of a folder of an older boros", () => {
  it("is not known, with what its files show, when the file of its start is empty", async () => {
    writeFileSync(job.inFolder("spawned"), "");
    leaveSignsOfLife(job.dir);
    writeFileSync(job.inFolder("output.log"), "of every start\n");
    const lost = { start: "", ending: NOT_KNOWN, ...LIFE_OF_LOST_JOB };
    expect(await lostStarts()).toEqual([lost]);
    await reapJob(job.dir);
    expect(await lostStarts()).toEqual([lost]);
  });

  it("has no length when it has no file of its start, and its record is its last sign of life", async () => {
    rmSync(job.inFolder("spawned"));
    const named = new Date("2026-12-24T10:00:01Z");
    utimesSync(job.inFolder("job.json"), named, named);
    expect(await lostStarts()).toEqual([{ start: "", ending: NOT_KNOWN, lastAliveAtMs: named.getTime() }]);
  });

  it("has no output told by the notes of a start before it", async () => {
    leaveOutputOfStart(job.dir, "an earlier start", "", "printed");
    expect(await lostStarts()).toEqual([expect.not.objectContaining({ outputEnd: expect.anything() })]);
  });
});
