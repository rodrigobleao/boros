import { existsSync, rmSync, writeFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { PAUSE_BEFORE_SECOND_LOOK_MS } from "../constants.ts";
import { endProcessesLeftByEndedJobs } from "../index.ts";
import { writeWhole } from "../job-files.ts";
import {
  ended,
  failed,
  LISTED_ONCE,
  leaveFolder,
  leaveOtherJob,
  looksAtMachine,
  NEVER_LISTED,
  OTHER,
  ofOther,
} from "../testing/folders-of-jobs.ts";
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

const job = jobOnMachineInMemory();
const endAll = async (depth = 1) =>
  (await endProcessesLeftByEndedJobs(job.root, depth)).filter(({ kind }) => kind !== "lost");

describe("what the ended jobs under a folder left", () => {
  it("is ended by mark, by list and by group, whether the job was lost or left its result, and told with its count", async () => {
    writeWhole(job.inFolder("processes.json"), [record(302)]);
    const other = leaveOtherJob(job, "other", { "result.json": null });
    const ofNoJob = processOf(1, { parent: 0 });
    const inGroupOfLost = processOf(101, { group: LEADER });
    job.machine = [ofNoJob, marked(301), processOf(302), inGroupOfLost, ofOther(401)];

    expect((await endAll()).toSorted((one, two) => one.folder.localeCompare(two.folder))).toEqual([
      ended(job.dir, MARK, 2),
      ended(other, OTHER, 1),
    ]);
    expect(job.pidsLeft()).toEqual([1]);
  });

  it("is told the same when it is asked again, with nothing listed or signalled", async () => {
    job.machine = [marked(301)];
    const first = await endAll();
    expect(first).toEqual([ended(job.dir, MARK, 1)]);
    for (const asked of [...Object.values(looks), ...Object.values(table)]) asked.mockClear();
    job.machine = [marked(302)];

    expect(await endAll()).toEqual(first);

    expect(signalled()).toEqual([]);
    expect(looksAtMachine()).toEqual(NEVER_LISTED);
  });

  it("is not told when it was only in the group, or when there was nothing", async () => {
    job.machine = [processOf(101, { group: LEADER })];
    leaveOtherJob(job, "other", { "endings.json": [{ start: OTHER, processes: [], isComplete: true }] });
    expect(await endAll()).toEqual([]);
    expect(job.pidsLeft()).toEqual([]);
  });

  it("is found and ended when one process is outside the group and one inside", async () => {
    job.machine = [marked(301), processOf(101, { group: LEADER })];
    expect(await endAll()).toEqual([ended(job.dir, MARK, 1)]);
    expect(job.pidsLeft()).toEqual([]);
  });

  it("is told for an earlier start too, also when the job that started last is running", async () => {
    job.machine = [marked(301)];
    await endAll();
    job.startAgainInFolder("77dd-second", 500);
    job.machine = [processOf(500)];
    expect(await endAll()).toEqual([ended(job.dir, MARK, 1)]);
    expect(job.pidsLeft()).toEqual([500]);
  });

  it("is looked for at the depth that is asked for", async () => {
    const deep = leaveOtherJob(job, "stream/run");
    job.machine = [marked(301), ofOther(401)];
    expect(await endAll(2)).toEqual([ended(deep, OTHER, 1)]);
    expect(job.pidsLeft()).toEqual([301]);
  });

  it("sees what a job started right before it ended, while the machine was being listed", async () => {
    job.leaveResult();
    job.machine = [processOf(LEADER)];
    let lists = 0;
    const answerThenEndJob = (seen: unknown) => {
      lists += 1;
      if (lists === 1) job.machine = [marked(301)];
      return seen;
    };
    looks.listMarkedProcesses.mockImplementationOnce(async () => answerThenEndJob(job.machine));
    table.listMembersOfEveryGroup.mockImplementationOnce(async () =>
      answerThenEndJob(job.machine.map(({ pid, group }) => ({ pid, group, startedAtMs: 0 }))),
    );
    expect(await endAll()).toEqual([ended(job.dir, MARK, 1)]);
  });
});

describe("the list of the machine, when nothing is left", () => {
  const leaveFoldersOfEachKind = (name: string) => {
    const gone = { start: OTHER, processes: [record(401)] };
    const folders = {
      result: leaveOtherJob(job, `${name}-result`, { "result.json": null }),
      lost: leaveOtherJob(job, `${name}-lost`, { "processes.json": [record(401)] }),
      never: leaveFolder(job, `${name}-never`, {}),
      done: leaveOtherJob(job, `${name}-done`, { "endings.json": [{ ...gone, isComplete: true }] }),
      cutShort: leaveOtherJob(job, `${name}-cut-short`, { "endings.json": [{ ...gone, isComplete: false }] }),
    };
    return [ended(folders.cutShort, OTHER, 1), ended(folders.done, OTHER, 1)];
  };

  it.each([1, 20])(
    "is asked for once, and so is one pause, with %i folders of each kind",
    async (folders) => {
      job.machine = [processOf(1, { parent: 0 }), processOf(900)];
      const told = Array.from({ length: folders }, (_, number) => leaveFoldersOfEachKind(`${number}`)).flat();

      const answered = await endAll();

      expect(answered).toHaveLength(told.length);
      expect(answered).toEqual(expect.arrayContaining(told));
      expect(looksAtMachine()).toEqual({ ...LISTED_ONCE, oneProcess: 2 * (2 * folders + 1) });
      expect(sleep.mock.calls).toEqual([[PAUSE_BEFORE_SECOND_LOOK_MS]]);
    },
  );

  it.each([
    { what: "its job left a result", leave: () => job.leaveResult() },
    { what: "its job never named itself", leave: () => job.loseBeforeItNamedItself() },
  ])("leaves a folder as it was when nothing was ever ended in it and $what", async ({ leave }) => {
    leave();
    leaveOtherJob(job, "other", {
      "endings.json": [{ start: "an earlier start", processes: [], isComplete: true }],
    });
    await endAll();
    expect(existsSync(job.inFolder("endings.json"))).toBe(false);
  });

  it("completes an ending that was cut short after its job left a result, with no look at a process", async () => {
    job.leaveResult();
    writeWhole(job.inFolder("endings.json"), [{ start: MARK, processes: [record(303)], isComplete: false }]);
    expect(await endAll()).toEqual([ended(job.dir, MARK, 1)]);
    expect(looksAtMachine()).toEqual(LISTED_ONCE);
    expect(sleep).not.toHaveBeenCalled();
  });

  it("completes an ending that was cut short in a folder that keeps an earlier one too", async () => {
    const earlier = { start: "an earlier start", processes: [record(301), record(302)], isComplete: true };
    const cutShort = { start: MARK, processes: [record(303)], isComplete: false };
    writeWhole(job.inFolder("endings.json"), [earlier, cutShort]);
    const both = [ended(job.dir, "an earlier start", 2), ended(job.dir, MARK, 1)];
    expect(await endAll()).toEqual(both);
    expect(looksAtMachine()).toEqual({ ...LISTED_ONCE, oneProcess: 2 });
    expect(await endAll()).toEqual(both);
  });

  it("is not asked for when there is no folder of a job, nor when the root is not there", async () => {
    rmSync(job.dir, { recursive: true });
    expect(await endAll()).toEqual([]);
    rmSync(job.root, { recursive: true });
    expect(await endAll()).toEqual([]);
    expect(looksAtMachine()).toEqual(NEVER_LISTED);
  });

  it.each([
    { what: "groups", asked: table.listMembersOfEveryGroup },
    { what: "marks", asked: looks.listMarkedProcesses },
  ])("is asked for again when the list of the $what was no answer", async ({ asked }) => {
    asked.mockRejectedValueOnce(NO_ANSWER).mockRejectedValueOnce(NO_ANSWER);
    job.machine = [marked(301)];
    expect(await endAll()).toEqual([ended(job.dir, MARK, 1)]);
    expect(sleep.mock.calls.slice(0, 3)).toEqual([[200], [200], [PAUSE_BEFORE_SECOND_LOOK_MS]]);
  });

  it.each([
    { what: "groups", asked: table.listMembersOfEveryGroup },
    { what: "marks", asked: looks.listMarkedProcesses },
  ])(
    "is told as a failure of the root when the system refuses three times the one of the $what, with nothing signalled and what was ended before told",
    async ({ asked }) => {
      const other = leaveOtherJob(job, "other", {
        "endings.json": [{ start: OTHER, processes: [record(401)], isComplete: true }],
      });
      job.machine = [marked(301)];
      for (let look = 0; look < 3; look++) asked.mockRejectedValueOnce(NO_ANSWER);
      expect(await endAll()).toEqual([
        ended(other, OTHER, 1),
        failed(job.root, "Error: The processes of the machine could not be listed: spawn /bin/ps EPERM"),
      ]);
      expect(signalled()).toEqual([]);

      expect(await endAll()).toHaveLength(2);
      expect(signalled()).toEqual([301]);
    },
  );
});

describe("the folder of an older boros", () => {
  it.each([
    { what: "whose file of the start is empty", leave: () => writeFileSync(job.inFolder("spawned"), "") },
    { what: "that has no file of the start", leave: () => rmSync(job.inFolder("spawned")) },
    { what: "where the job never named itself", leave: () => job.loseBeforeItNamedItself() },
  ])("is no error, $what, and a process with an empty mark is none of its job", async ({ leave }) => {
    leave();
    job.machine = [processOf(400, { marks: [""] })];
    expect(await endAll()).toEqual([]);
    expect(job.pidsLeft()).toEqual([400]);
  });

  it("has what is in the group of its job ended", async () => {
    writeFileSync(job.inFolder("spawned"), "");
    job.machine = [processOf(101, { group: LEADER })];
    expect(await endAll()).toEqual([]);
    expect(job.pidsLeft()).toEqual([]);
  });
});
