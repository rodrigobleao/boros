import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { RESULT_FILE, SPAWNED_FILE } from "../constants.ts";
import { foldersOfJobsUnderWay } from "../index.ts";
import { writeWhole } from "../job-files.ts";

let root = "";
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "boros-jobs-under-way-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function leaveNothingStartedIn(folder: string): void {
  mkdirSync(folder, { recursive: true });
}

function leaveStartingJobIn(folder: string): void {
  mkdirSync(folder, { recursive: true });
  writeWhole(join(folder, SPAWNED_FILE), "spawned by a test");
}

function leaveLostJobIn(folder: string): void {
  leaveStartingJobIn(folder);
  const longAgo = new Date(0);
  utimesSync(join(folder, SPAWNED_FILE), longAgo, longAgo);
}

function leaveEndedJobIn(folder: string): void {
  leaveStartingJobIn(folder);
  writeWhole(join(folder, RESULT_FILE), null);
}

const everythingUnder = (folder: string) =>
  ["", ...readdirSync(folder, { recursive: true, encoding: "utf8" }).sort()].map((name) => {
    const { ino, mode, mtimeMs, ctimeMs } = statSync(join(folder, name));
    return { name, ino, mode, mtimeMs, ctimeMs };
  });

async function whileLocked(folder: string, look: () => Promise<void>): Promise<void> {
  chmodSync(folder, 0o000);
  try {
    await look();
  } finally {
    chmodSync(folder, 0o700);
  }
}

describe.each([
  { depth: 2, jobs: ["stream-1/run-1", "stream-1/run-2", "stream-2/run-1"] },
  {
    depth: 3,
    jobs: [
      "stream-1/round-1/1-lint",
      "stream-1/round-1/2-tests",
      "stream-1/round-2/1-lint",
      "stream-2/round-1/1-lint",
    ],
  },
])("the folders of the jobs under way at depth $depth", ({ depth, jobs }) => {
  const startEveryJob = () => {
    const folders = jobs.map((job) => join(root, job));
    for (const folder of folders) leaveStartingJobIn(folder);
    return folders;
  };
  const found = async () => (await foldersOfJobsUnderWay(root, depth)).sort();

  it("are none when the root is not there", async () => {
    expect(await foldersOfJobsUnderWay(join(root, "missing"), depth)).toEqual([]);
  });

  it("are none when the root is empty", async () => {
    expect(await found()).toEqual([]);
  });

  it("are all of them, whatever folders they lie in, as whole paths under the root", async () => {
    const folders = startEveryJob();
    expect(await found()).toEqual(folders);
  });

  it("leave out a job that ended, one that was lost, and a folder where nothing was started", async () => {
    const folders = startEveryJob();
    for (const parent of new Set(folders.map((folder) => dirname(folder)))) {
      leaveEndedJobIn(join(parent, "0-ended"));
      leaveLostJobIn(join(parent, "0-lost"));
      leaveNothingStartedIn(join(parent, "0-nothing"));
    }
    expect(await found()).toEqual(folders);
  });

  it("leave out the jobs that are less deep and the ones that are deeper", async () => {
    const folders = startEveryJob();
    for (const folder of folders) {
      leaveStartingJobIn(dirname(folder));
      leaveStartingJobIn(join(folder, "deeper"));
    }
    leaveStartingJobIn(root);
    leaveStartingJobIn(join(dirname(dirname(folders[0] ?? "")), "0-less-deep"));
    leaveStartingJobIn(join(dirname(folders[0] ?? ""), "0-nothing", "deeper"));
    expect(await found()).toEqual(folders);
  });

  it("are found among files, which are passed over at every level", async () => {
    const folders = startEveryJob();
    for (let folder = folders[0] ?? ""; folder !== root; folder = dirname(folder)) {
      writeWhole(join(dirname(folder), "0-file"), "not a folder");
    }
    expect(await found()).toEqual(folders);
  });

  it("fail to be answered when a folder at any level may not be read, from the root to a job", async () => {
    const folders = startEveryJob();
    const levels = (jobs.at(-1) ?? "").split("/");
    const fromRootToJob = [root, ...levels.map((_, level) => join(root, ...levels.slice(0, level + 1)))];
    expect(fromRootToJob).toHaveLength(depth + 1);
    for (const folder of fromRootToJob) {
      await whileLocked(folder, () => expect(found()).rejects.toMatchObject({ code: "EACCES" }));
    }
    expect(await found()).toEqual(folders);
  });

  it("are only looked at: nothing under the root is written, changed or taken away", async () => {
    const [first = ""] = startEveryJob();
    leaveEndedJobIn(join(dirname(first), "0-ended"));
    leaveLostJobIn(join(dirname(first), "0-lost"));
    leaveNothingStartedIn(join(dirname(first), "0-nothing"));
    const before = everythingUnder(root);
    await found();
    expect(everythingUnder(root)).toEqual(before);
  });
});
