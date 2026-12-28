import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describeRehearsalTurns } from "@boros/application/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { acquireInstanceLock, rehearsalTurnsIn, takeRehearsalLock, workingIn } from "../instance-lock.ts";

const { startsOfLivingProcesses } = vi.hoisted(() => ({
  startsOfLivingProcesses: new Map<number, string>(),
}));

vi.mock("@boros/jobs", async (actual) => ({
  ...(await actual<object>()),
  ownStart: () => "now",
  startOf: (pid: number) => Promise.resolve(startsOfLivingProcesses.get(pid)),
}));

const OWN_HOLDER = { pid: process.pid, startedAt: "now" };
const OTHER_HOLDER = { pid: 4_000_001, startedAt: "earlier" };

async function takeRehearsalLockThatIsFree(dataDir: string): Promise<{ release: () => void }> {
  const answer = await takeRehearsalLock(dataDir);
  if (answer.status === "held") throw new Error(`held by process ${answer.holder.pid}`);
  return answer;
}

const BOTH_LOCKS = [
  {
    whose: "a boros",
    file: "run.lock",
    fileOfOtherLock: "rehearsal.lock",
    takeLock: acquireInstanceLock,
    takeOtherLock: takeRehearsalLockThatIsFree,
  },
  {
    whose: "a rehearsal",
    file: "rehearsal.lock",
    fileOfOtherLock: "run.lock",
    takeLock: takeRehearsalLockThatIsFree,
    takeOtherLock: acquireInstanceLock,
  },
];

let dataDir: string;

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "boros-lock-holders-"));
  startsOfLivingProcesses.clear();
  startsOfLivingProcesses.set(OWN_HOLDER.pid, OWN_HOLDER.startedAt);
});

afterEach(() => rmSync(dataDir, { recursive: true, force: true }));

function writeLockOfOtherHolder(file: string): string {
  const text = `${JSON.stringify(OTHER_HOLDER, undefined, 2)}\n`;
  writeFileSync(join(dataDir, file), text);
  return text;
}

function readHolderInLock(file: string): unknown {
  return JSON.parse(readFileSync(join(dataDir, file), "utf8"));
}

describe.each(BOTH_LOCKS)("the lock of $whose", ({ file, fileOfOtherLock, takeLock, takeOtherLock }) => {
  it("names this process while it is taken, and its file is gone once it is given back", async () => {
    const lock = await takeLock(dataDir);
    expect(readHolderInLock(file)).toEqual(OWN_HOLDER);
    lock.release();
    expect(existsSync(join(dataDir, file))).toBe(false);
  });

  it("can be taken again after it was given back twice", async () => {
    const lock = await takeLock(dataDir);
    lock.release();
    lock.release();
    await takeLock(dataDir);
    expect(readHolderInLock(file)).toEqual(OWN_HOLDER);
  });

  it("leaves the lock to the next one that took it, when it is given back twice", async () => {
    const lock = await takeLock(dataDir);
    lock.release();
    const text = writeLockOfOtherHolder(file);
    lock.release();
    expect(readFileSync(join(dataDir, file), "utf8")).toBe(text);
  });

  it("is given back without a failure when its file is gone already", async () => {
    const lock = await takeLock(dataDir);
    rmSync(join(dataDir, file));
    expect(() => lock.release()).not.toThrow();
  });

  it("is taken over from a process that is gone", async () => {
    writeLockOfOtherHolder(file);
    const lock = await takeLock(dataDir);
    expect(readHolderInLock(file)).toEqual(OWN_HOLDER);
    lock.release();
    expect(existsSync(join(dataDir, file))).toBe(false);
  });

  it("is taken over from a process whose id now belongs to another", async () => {
    startsOfLivingProcesses.set(OTHER_HOLDER.pid, "later");
    writeLockOfOtherHolder(file);
    await takeLock(dataDir);
    expect(readHolderInLock(file)).toEqual(OWN_HOLDER);
  });

  it("is taken while a living process holds the other lock, whose file stays as it was", async () => {
    startsOfLivingProcesses.set(OTHER_HOLDER.pid, OTHER_HOLDER.startedAt);
    const text = writeLockOfOtherHolder(fileOfOtherLock);
    const lock = await takeLock(dataDir);
    expect(readHolderInLock(file)).toEqual(OWN_HOLDER);
    lock.release();
    expect(readFileSync(join(dataDir, fileOfOtherLock), "utf8")).toBe(text);
  });

  it("stays taken when this process takes the other lock too and gives it back", async () => {
    await takeLock(dataDir);
    const other = await takeOtherLock(dataDir);
    expect(readHolderInLock(fileOfOtherLock)).toEqual(OWN_HOLDER);
    other.release();
    expect(existsSync(join(dataDir, fileOfOtherLock))).toBe(false);
    expect(readHolderInLock(file)).toEqual(OWN_HOLDER);
  });
});

describe("a lock that a living process holds", () => {
  beforeEach(() => {
    startsOfLivingProcesses.set(OTHER_HOLDER.pid, OTHER_HOLDER.startedAt);
  });

  it("keeps another boros out, names the process that works there and stays as it was", async () => {
    const text = writeLockOfOtherHolder("run.lock");
    await expect(acquireInstanceLock(dataDir)).rejects.toThrow(
      new Error("Another boros is working in this folder (process 4000001)."),
    );
    expect(readFileSync(join(dataDir, "run.lock"), "utf8")).toBe(text);
  });

  it("is an answer for a rehearsal, with the process that holds it, and stays as it was", async () => {
    const text = writeLockOfOtherHolder("rehearsal.lock");
    expect(await takeRehearsalLock(dataDir)).toEqual({ status: "held", holder: OTHER_HOLDER });
    expect(readFileSync(join(dataDir, "rehearsal.lock"), "utf8")).toBe(text);
  });

  it("keeps out a second rehearsal of the process that is at one already", async () => {
    const first = await takeRehearsalLock(dataDir);
    expect(first.status).toBe("taken");
    expect(await takeRehearsalLock(dataDir)).toEqual({ status: "held", holder: OWN_HOLDER });
  });
});

describeRehearsalTurns("the lock of a rehearsal in a data folder", () => ({
  turns: rehearsalTurnsIn(dataDir),
  turnsOfAnother: rehearsalTurnsIn(dataDir),
}));

describe("a rehearsal lock that cannot be read", () => {
  it("is a failure and not a lock to take over", async () => {
    writeLockOfOtherHolder("rehearsal.lock");
    chmodSync(join(dataDir, "rehearsal.lock"), 0o000);
    await expect(takeRehearsalLock(dataDir)).rejects.toMatchObject({ code: "EACCES" });
    expect(existsSync(join(dataDir, "rehearsal.lock"))).toBe(true);
  });
});

describe("workingIn", () => {
  it("answers the boros that holds the lock and is alive", async () => {
    startsOfLivingProcesses.set(OTHER_HOLDER.pid, OTHER_HOLDER.startedAt);
    writeLockOfOtherHolder("run.lock");
    expect(await workingIn(dataDir)).toEqual(OTHER_HOLDER);
  });

  it("answers nobody for a boros that is gone", async () => {
    writeLockOfOtherHolder("run.lock");
    expect(await workingIn(dataDir)).toBeUndefined();
  });

  it("answers nobody when the id of a boros that is gone was given to another process", async () => {
    startsOfLivingProcesses.set(OTHER_HOLDER.pid, "later");
    writeLockOfOtherHolder("run.lock");
    expect(await workingIn(dataDir)).toBeUndefined();
  });

  it("answers nobody while only a rehearsal holds a lock", async () => {
    startsOfLivingProcesses.set(OTHER_HOLDER.pid, OTHER_HOLDER.startedAt);
    writeLockOfOtherHolder("rehearsal.lock");
    expect(await workingIn(dataDir)).toBeUndefined();
  });
});
