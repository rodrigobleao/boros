import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LOCK_FILE } from "../../constants.ts";
import { acquireInstanceLock, workingIn } from "../instance-lock.ts";

// The start of this process is read from the table of processes, which a sandbox may forbid; these
// tests are about the files, and no lock they write names a process that is asked about.
vi.mock("@boros/jobs", async (actual) => ({
  ...(await actual<object>()),
  ownStart: () => "now",
}));

const made: string[] = [];

function dataFolder(): string {
  const folder = mkdtempSync(join(tmpdir(), "boros-instance-lock-"));
  made.push(folder);
  return folder;
}

afterEach(() => {
  for (const folder of made.splice(0)) {
    chmodSync(folder, 0o755);
    const lock = join(folder, LOCK_FILE);
    if (existsSync(lock)) chmodSync(lock, 0o644);
    rmSync(folder, { recursive: true, force: true });
  }
});

function unreadableLock(folder: string): string {
  const lock = join(folder, LOCK_FILE);
  writeFileSync(lock, JSON.stringify({ pid: 1, startedAt: "earlier" }));
  chmodSync(lock, 0o000);
  return lock;
}

describe("workingIn", () => {
  it("answers no holder when there is no lock file", async () => {
    expect(await workingIn(dataFolder())).toBeUndefined();
  });

  it("answers no holder for a lock that a killed process left half-written", async () => {
    const folder = dataFolder();
    writeFileSync(join(folder, LOCK_FILE), '{"pid":');
    expect(await workingIn(folder)).toBeUndefined();
  });

  it("answers no holder for a lock that does not name a process", async () => {
    const folder = dataFolder();
    writeFileSync(join(folder, LOCK_FILE), JSON.stringify({ pid: "one" }));
    expect(await workingIn(folder)).toBeUndefined();
  });

  it("fails when the lock file is there but cannot be read", async () => {
    const folder = dataFolder();
    const lock = unreadableLock(folder);
    await expect(workingIn(folder)).rejects.toMatchObject({ code: "EACCES" });
    expect(existsSync(lock)).toBe(true);
  });
});

describe("acquireInstanceLock", () => {
  it("takes the lock in an empty data folder, and gives it back", async () => {
    const folder = dataFolder();
    const lock = await acquireInstanceLock(folder);
    expect(JSON.parse(readFileSync(join(folder, LOCK_FILE), "utf8"))).toMatchObject({
      pid: process.pid,
    });
    lock.release();
    expect(existsSync(join(folder, LOCK_FILE))).toBe(false);
  });

  it("answers the holder that it wrote in the file, which is this process", async () => {
    const folder = dataFolder();
    const lock = await acquireInstanceLock(folder);
    expect(lock.holder).toEqual({ pid: process.pid, startedAt: "now" });
    expect(JSON.parse(readFileSync(join(folder, LOCK_FILE), "utf8"))).toEqual(lock.holder);
    lock.release();
  });

  it("takes over a lock that names no holder", async () => {
    const folder = dataFolder();
    writeFileSync(join(folder, LOCK_FILE), '{"pid":');
    const lock = await acquireInstanceLock(folder);
    expect(JSON.parse(readFileSync(join(folder, LOCK_FILE), "utf8"))).toMatchObject({
      pid: process.pid,
    });
    lock.release();
  });

  it("fails, and leaves the lock, when the lock file is there but cannot be read", async () => {
    const folder = dataFolder();
    const lock = unreadableLock(folder);
    await expect(acquireInstanceLock(folder)).rejects.toMatchObject({ code: "EACCES" });
    expect(existsSync(lock)).toBe(true);
  });

  it("fails with the error of the system when the data folder cannot be written", async () => {
    const folder = dataFolder();
    chmodSync(folder, 0o555);
    const taking = acquireInstanceLock(folder);
    await expect(taking).rejects.toMatchObject({ code: "EACCES" });
    await expect(taking).rejects.not.toThrow("Could not take the lock");
  });
});
