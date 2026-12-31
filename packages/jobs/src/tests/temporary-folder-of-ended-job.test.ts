import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { removeTemporaryFolderOfEndedJob, temporaryFolderOfJob } from "../index.ts";
import { looksAtMachine, NEVER_LISTED } from "../testing/folders-of-jobs.ts";
import {
  jobOnMachineInMemory,
  LEADER,
  marked,
  processOf,
  signalled,
  table,
} from "../testing/machine-in-memory.ts";
import { temporaryPlace } from "../testing/temporary-place.ts";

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
const place = temporaryPlace();
let own = "";
beforeEach(() => {
  own = temporaryFolderOfJob(job.dir);
});

const removeOnceEnded = () => removeTemporaryFolderOfEndedJob(job.dir, "a gate");

describe("the temporary folder of a job that may have ended", () => {
  it("stays while the job is running or starting, and nothing of the job is ended", async () => {
    mkdirSync(own);
    job.machine = [processOf(LEADER), marked(301)];
    await removeOnceEnded();
    rmSync(job.inFolder("job.json"));
    await removeOnceEnded();
    expect(existsSync(own)).toBe(true);
    expect(job.pidsLeft()).toEqual([LEADER, 301]);
  });

  it("stays when two looks took the job for gone and its ending finds it alive, and nothing of the job is ended", async () => {
    mkdirSync(own);
    job.machine = [processOf(LEADER), marked(301)];
    table.startOf.mockResolvedValueOnce(undefined).mockResolvedValueOnce(undefined);
    await removeOnceEnded();
    expect(table.startOf.mock.calls.length).toBeGreaterThan(2);
    expect(existsSync(own)).toBe(true);
    expect(job.pidsLeft()).toEqual([LEADER, 301]);
  });

  it.each([
    ["left its result", () => job.leaveResult()],
    ["was lost", () => {}],
  ])("goes after what the job left running, when the job %s", async (_how, end) => {
    end();
    mkdirSync(own);
    job.machine = [marked(301)];
    const thereWhenSignalled: boolean[] = [];
    table.kill.mockImplementation((pid) => {
      thereWhenSignalled.push(existsSync(own));
      mkdtempSync(join(own, "written-late-"));
      job.takeAway(pid);
    });
    await removeOnceEnded();
    expect(signalled()).toEqual([301]);
    expect(thereWhenSignalled).toEqual([true]);
    expect(readdirSync(place.temporary)).toEqual([]);
  });

  it("is refused when a link is in its place, once what the job left is ended", async () => {
    symlinkSync(place.target, own);
    job.machine = [marked(301)];
    await expect(removeOnceEnded()).rejects.toThrow(
      `${own} is the place of the temporary folder of a gate, and what is there is a link. boros left it as it is: see whose it is and take it away.`,
    );
    expect(job.pidsLeft()).toEqual([]);
    expect(readdirSync(place.target)).toEqual(["kept"]);
  });

  it("costs no look at the machine when there is none, and the folder of the job stays as it was", async () => {
    const before = readdirSync(job.dir);
    await removeOnceEnded();
    expect(looksAtMachine()).toEqual(NEVER_LISTED);
    expect(readdirSync(job.dir)).toEqual(before);
  });
});
