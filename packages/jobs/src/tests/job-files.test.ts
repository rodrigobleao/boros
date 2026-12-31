import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { JOB_FILE, SPAWNED_FILE } from "../constants.ts";
import { markStopped } from "../control.ts";
import { foldersIn, markOfStart, readJson, stopMarkOf, writeWhole } from "../job-files.ts";
import { inspectJob } from "../where-job-is.ts";

const modeOf = (path: string) => statSync(path).mode & 0o777;

let root = "";
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "boros-job-files-"));
});

const locked: string[] = [];
afterEach(() => {
  for (const path of locked.splice(0)) chmodSync(path, 0o700);
  rmSync(root, { recursive: true, force: true });
});

function lock(path: string): void {
  locked.push(path);
  chmodSync(path, 0o000);
}

const failure = (code: string) => expect.objectContaining({ code });

describe("a file of a job, read as JSON", () => {
  it("is nothing when it is not there", () => {
    expect(readJson(join(root, "missing.json"))).toBeUndefined();
  });

  it("is what was written", () => {
    const file = join(root, "written.json");
    writeWhole(file, { pid: 7 });
    expect(readJson(file)).toEqual({ pid: 7 });
  });

  it("fails when it may not be read", () => {
    const file = join(root, "locked.json");
    writeWhole(file, { pid: 7 });
    lock(file);
    expect(() => readJson(file)).toThrow(failure("EACCES"));
  });

  it("fails when what should be its folder is a file", () => {
    const file = join(root, "file");
    writeFileSync(file, "");
    expect(() => readJson(join(file, JOB_FILE))).toThrow(failure("ENOTDIR"));
  });

  it("fails when it holds a text that is not JSON", () => {
    const file = join(root, "broken.json");
    writeFileSync(file, '{ "pid": 7');
    expect(() => readJson(file)).toThrow(SyntaxError);
  });
});

describe("the mark of the start of a job", () => {
  const spawned = () => join(root, SPAWNED_FILE);

  it("is what the start wrote", () => {
    writeWhole(spawned(), "5f0c-first");
    expect(markOfStart(root)).toBe("5f0c-first");
  });

  it("is nothing when the file is empty, as an older boros left it", () => {
    writeFileSync(spawned(), "");
    expect(markOfStart(root)).toBeUndefined();
  });

  it("is nothing when there is no file", () => {
    expect(markOfStart(root)).toBeUndefined();
  });

  it("fails to be told when the file holds something else", () => {
    writeWhole(spawned(), 7);
    expect(() => markOfStart(root)).toThrow();
  });
});

describe("a job whose record may not be read", () => {
  it("fails whoever looks at it, instead of being taken for one that never ran", async () => {
    const record = join(root, JOB_FILE);
    writeWhole(record, { pid: process.pid, startedAt: "a while ago" });
    lock(record);
    await expect(inspectJob(root)).rejects.toMatchObject({ code: "EACCES" });
  });
});

describe("the folders in a folder", () => {
  it("are none when it is not there", () => {
    expect(foldersIn(join(root, "missing"))).toEqual([]);
  });

  it("are the folders it holds, without its files", () => {
    mkdirSync(join(root, "run-1"));
    writeFileSync(join(root, "file"), "");
    expect(foldersIn(root)).toEqual(["run-1"]);
  });

  it("fail to be listed when it may not be read", () => {
    const folder = join(root, "locked");
    mkdirSync(folder);
    lock(folder);
    expect(() => foldersIn(folder)).toThrow(failure("EACCES"));
  });

  it("fail to be listed when it is a file", () => {
    const file = join(root, "file");
    writeFileSync(file, "");
    expect(() => foldersIn(file)).toThrow(failure("ENOTDIR"));
  });
});

describe("what is written in the folder of a job", () => {
  it("can be read by its owner only", () => {
    const file = join(root, "written.json");
    writeWhole(file, { pid: 7 });
    expect(modeOf(file)).toBe(0o600);
  });

  it("has a stop mark for its owner only, in folders for their owner only", () => {
    const stream = join(root, "stream");
    const run = join(stream, "run");
    markStopped(run);
    expect([stream, run, stopMarkOf(run)].map(modeOf)).toEqual([0o700, 0o700, 0o600]);
  });

  it("leaves the mode of a folder and of a stop mark that were already there", () => {
    const mark = stopMarkOf(root);
    writeFileSync(mark, "");
    chmodSync(mark, 0o640);
    chmodSync(root, 0o750);
    markStopped(root);
    expect(existsSync(mark)).toBe(true);
    expect([root, mark].map(modeOf)).toEqual([0o750, 0o640]);
  });
});
