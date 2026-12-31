import { readdirSync, readFileSync, statSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MOST_LOOKS_KEPT_OF_START, PAUSE_AFTER_NO_ANSWER_MS } from "../constants.ts";
import { reapJob, startJob, waitForJob } from "../control.ts";
import { emptyFolderButForEndings, endProcessesLeftByEndedJobs, foldersOfJobsUnderWay } from "../index.ts";
import { writeWhole } from "../job-files.ts";
import { looksKeptInFolder } from "../looks-kept.ts";
import { leaveOtherJob, OTHER } from "../testing/folders-of-jobs.ts";
import {
  jobOnMachineInMemory,
  LEADER,
  looks as lists,
  MARK,
  marked,
  NO_ANSWER,
  processOf,
  SAID_GONE,
  SAID_NOTHING,
  sleep,
  table,
} from "../testing/machine-in-memory.ts";
import { inspectJob } from "../where-job-is.ts";

const hidden = vi.hoisted(() => ({ paths: new Set<string>() }));

vi.mock("node:fs", async (actual) => {
  const real = await actual<typeof import("node:fs")>();
  return {
    ...real,
    statSync: (path: string, options: object) =>
      hidden.paths.has(path) ? undefined : real.statSync(path, options),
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

const NOW_MS = Date.UTC(2026, 11, 30, 12);
const LONG_PAUSE_MS = 5_000;
const LOST = { state: "lost" };

const job = jobOnMachineInMemory();
const clock = { nowMs: 0 };
beforeEach(() => {
  hidden.paths.clear();
  vi.setSystemTime(NOW_MS);
  clock.nowMs = 0;
  const now = vi.spyOn(performance, "now").mockImplementation(() => clock.nowMs);
  return () => now.mockRestore();
});

const written = (): unknown => JSON.parse(readFileSync(job.inFolder("looks.json"), "utf8"));
const hasLooks = () => readdirSync(job.dir).includes("looks.json");
const startsKept = () => looksKeptInFolder(job.dir).map(({ start }) => start);
const looksOfLast = () => looksKeptInFolder(job.dir).at(-1)?.looks ?? [];
const answersOfLast = () => looksOfLast().map(({ answer }) => answer);

const answerNextLooks = (...answers: readonly ("gone" | "nothing")[]) => {
  for (const answer of answers) {
    if (answer === "gone") table.startOf.mockResolvedValueOnce(undefined);
    else table.startOf.mockRejectedValueOnce(NO_ANSWER);
  }
};

const nextLookTakes = (tookMs: number, act: () => void = () => {}) =>
  table.startOf.mockImplementationOnce(async () => {
    clock.nowMs += tookMs;
    act();
  });

const duringPauses = (act: () => void) =>
  sleep.mockImplementation(async (ms) => {
    vi.setSystemTime(Date.now() + ms);
    act();
  });

describe("the looks that a job was told lost by", () => {
  it("are in its folder, each with when it was made, its answer, its time and the age of the last sign of life", async () => {
    job.signalLifeAt(NOW_MS);
    const lastSignSeconds = (NOW_MS - 999.6) / 1_000;
    utimesSync(job.inFolder("alive"), lastSignSeconds, lastSignSeconds);
    nextLookTakes(12);
    nextLookTakes(6_034);
    expect(await inspectJob(job.dir)).toEqual(LOST);
    expect(written()).toEqual([
      {
        start: MARK,
        looks: [
          { lookedAtMs: NOW_MS, tookMs: 12, lastSignOfLifeAgeMs: 1_000, answer: SAID_GONE },
          {
            lookedAtMs: NOW_MS + LONG_PAUSE_MS,
            tookMs: 6_034,
            lastSignOfLifeAgeMs: 1_000 + LONG_PAUSE_MS,
            answer: SAID_GONE,
          },
        ],
      },
    ]);
    expect(statSync(job.inFolder("looks.json")).mode & 0o777).toBe(0o600);
  });

  it("say how long the answer took also when the time of the machine is set meanwhile", async () => {
    nextLookTakes(12, () => vi.setSystemTime(NOW_MS + 3_600_000));
    await inspectJob(job.dir);
    expect(looksOfLast()[0]).toMatchObject({ lookedAtMs: NOW_MS, tookMs: 12 });
  });

  it("have the ones without an answer since the first that said gone, with why, and none from before it", async () => {
    answerNextLooks("nothing", "gone", "nothing", "gone");
    await inspectJob(job.dir);
    expect(answersOfLast()).toEqual([SAID_GONE, SAID_NOTHING, SAID_GONE]);
    expect(looksOfLast()[0]?.lookedAtMs).toBe(NOW_MS + PAUSE_AFTER_NO_ANSWER_MS);
  });

  it("leave the age out when there was no sign of life, and do not say zero", async () => {
    hidden.paths.add(job.inFolder("job.json"));
    duringPauses(() => hidden.paths.clear());
    await inspectJob(job.dir);
    expect(looksOfLast()).toEqual([
      { lookedAtMs: NOW_MS, tookMs: 0, answer: SAID_GONE },
      expect.objectContaining({ lastSignOfLifeAgeMs: NOW_MS + LONG_PAUSE_MS }),
    ]);
  });

  it.each([
    { what: "all of them when they are as many as the bound", more: 0 },
    { what: "the first and the last ones when there was one more", more: 1 },
    { what: "the first and the last ones when there were three more", more: 3 },
  ])("are $what", async ({ more }) => {
    const unanswered = MOST_LOOKS_KEPT_OF_START - 2 + more;
    answerNextLooks("gone", ...Array.from({ length: unanswered }, () => "nothing" as const), "gone");
    await inspectJob(job.dir);
    const secondLookAtMs = NOW_MS + LONG_PAUSE_MS;
    const later = Array.from(
      { length: MOST_LOOKS_KEPT_OF_START - 1 },
      (_, place) => secondLookAtMs + (more + place) * PAUSE_AFTER_NO_ANSWER_MS,
    );
    expect(looksOfLast().map(({ lookedAtMs }) => lookedAtMs)).toEqual([NOW_MS, ...later]);
    expect(answersOfLast()).toEqual([SAID_GONE, ...later.slice(1).map(() => SAID_NOTHING), SAID_GONE]);
  });

  it("are written before anything that the job left is ended, and before its record", async () => {
    job.machine = [marked(301)];
    const seen: unknown[] = [];
    table.kill.mockImplementationOnce((pid) => {
      seen.push(startsKept(), readdirSync(job.dir).includes("lost.json"));
      job.takeAway(pid);
    });
    expect(await waitForJob(job.dir)).toEqual(LOST);
    expect(seen).toEqual([[MARK], false]);
    expect(answersOfLast()).toEqual([SAID_GONE, SAID_GONE]);
  });

  it("are written again, in the same entry, when the job is judged anew before its ending is complete", async () => {
    await inspectJob(job.dir);
    vi.setSystemTime(NOW_MS + 60_000);
    await inspectJob(job.dir);
    expect(startsKept()).toEqual([MARK]);
    expect(looksOfLast().map(({ lookedAtMs }) => lookedAtMs)).toEqual([
      NOW_MS + 60_000,
      NOW_MS + 60_000 + LONG_PAUSE_MS,
    ]);
  });

  it("stay as they are once the ending is complete, though one look is then enough", async () => {
    await waitForJob(job.dir);
    const before = written();
    vi.setSystemTime(NOW_MS + 60_000);
    expect(await inspectJob(job.dir)).toEqual(LOST);
    expect(written()).toEqual(before);
  });

  it("are the one that was enough when boros had ended the job before anyone judged it lost", async () => {
    const earlier = [{ start: "an earlier start", looks: [] }];
    writeWhole(job.inFolder("looks.json"), earlier);
    job.machine = [processOf(LEADER)];
    await reapJob(job.dir);
    expect(written()).toEqual(earlier);
    expect(await inspectJob(job.dir)).toEqual(LOST);
    expect(startsKept()).toEqual(["an earlier start", MARK]);
    expect(answersOfLast()).toEqual([SAID_GONE]);
  });
});

describe("the looks at the starts of one folder", () => {
  it("have an entry for each, which stay after the next start and after the folder is emptied", async () => {
    await waitForJob(job.dir);
    job.startAgainInFolder(OTHER, 200);
    await waitForJob(job.dir);
    expect(startsKept()).toEqual([MARK, OTHER]);
    const kept = written();

    await expect(startJob(job.dir, { program: join(job.root, "missing"), args: [] })).rejects.toThrow(
      "ENOENT",
    );
    expect(written()).toEqual(kept);

    emptyFolderButForEndings(job.dir);
    expect(readdirSync(job.dir).toSorted()).toEqual(["endings.json", "looks.json", "lost.json"]);
    expect(written()).toEqual(kept);
  });

  it("stay for the start before when the last one turns out to live", async () => {
    await waitForJob(job.dir);
    const kept = written();
    job.startAgainInFolder(OTHER, 200);
    await inspectJob(job.dir);
    expect(startsKept()).toEqual([MARK, OTHER]);
    job.machine = [processOf(200)];
    expect(await inspectJob(job.dir)).toEqual({ state: "running", pid: 200 });
    expect(written()).toEqual(kept);
    const { ino } = statSync(job.inFolder("looks.json"));
    await inspectJob(job.dir);
    expect(statSync(job.inFolder("looks.json")).ino).toBe(ino);
  });
});

describe("the looks at jobs that nobody waited for", () => {
  it("are kept for each job that is found gone when the jobs under way are listed", async () => {
    const other = leaveOtherJob(job);
    expect(await foldersOfJobsUnderWay(job.root, 1)).toEqual([]);
    for (const folder of [job.dir, other]) {
      expect(looksKeptInFolder(folder)).toMatchObject([
        { looks: [{ answer: SAID_GONE }, { answer: SAID_GONE }] },
      ]);
    }
  });

  it.each([
    { left: "nothing", machine: [processOf(400)], answers: [SAID_GONE] },
    { left: "a process", machine: [marked(301)], answers: [SAID_GONE, SAID_GONE] },
  ])("are those at its own process, and nothing of the lists, when it left $left", async (one) => {
    job.machine = one.machine;
    await endProcessesLeftByEndedJobs(job.root, 1);
    expect(answersOfLast()).toEqual(one.answers);
  });

  it("are none when only a list was looked at, since its ending was completed meanwhile", async () => {
    lists.listMarkedProcesses.mockImplementationOnce(async () => {
      writeWhole(job.inFolder("endings.json"), [{ start: MARK, processes: [], isComplete: true }]);
      return [];
    });
    await endProcessesLeftByEndedJobs(job.root, 1);
    expect(hasLooks()).toBe(false);
  });
});
