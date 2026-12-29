import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ENDING_WAITS, madeReady, Readied } from "../at-work.ts";

const AT_WORK = "boros-at-work";
const REVIEWED = "refs/boros/reviewed/";

let place: string;
let indexLock: string;
let reviewedLock: string;
let reviewedName: string;

beforeEach(() => {
  place = mkdtempSync(join(tmpdir(), "boros-at-work-unreadable-"));
  indexLock = join(place, "index.lock");
  reviewedLock = join(place, REVIEWED, "one.lock");
  reviewedName = join(place, REVIEWED, "one");
  writeFileSync(indexLock, "");
});

afterEach(() => rmSync(place, { recursive: true, force: true }));

function makeFolderOfGitsAtWork(): void {
  mkdirSync(join(place, AT_WORK));
}

function makeFolderOfReviewedNames(): void {
  mkdirSync(join(place, REVIEWED), { recursive: true });
  writeFileSync(reviewedName, "");
  writeFileSync(reviewedLock, "");
}

function makePlaceReady(): Promise<void> {
  return madeReady(place, [indexLock], ENDING_WAITS);
}

describe("a place where a folder that boros reads for what was left does not exist", () => {
  it("is made ready without the folder of gits at work, and again with the same result", async () => {
    makeFolderOfReviewedNames();
    for (const _time of ["first", "second"]) {
      await makePlaceReady();
      expect(readdirSync(join(place, AT_WORK))).toEqual([]);
      expect([indexLock, reviewedLock, reviewedName].map((path) => existsSync(path))).toEqual([
        false,
        false,
        true,
      ]);
    }
  });

  it("is made ready without the folder of reviewed names, and again with the same result", async () => {
    makeFolderOfGitsAtWork();
    for (const _time of ["first", "second"]) {
      await makePlaceReady();
      expect(existsSync(indexLock)).toBe(false);
      expect(readdirSync(place)).toEqual([AT_WORK]);
    }
  });
});

describe("a place where a folder that boros reads for what was left cannot be read", () => {
  it.each([
    ["gits at work", AT_WORK],
    ["reviewed names", REVIEWED],
  ])("fails for the folder of %s and keeps its locks, until the folder can be read", async (_name, shut) => {
    makeFolderOfGitsAtWork();
    makeFolderOfReviewedNames();
    const folder = join(place, shut);
    const readied = new Readied();
    chmodSync(folder, 0o000);
    try {
      const failure = { code: "EACCES", syscall: "scandir", path: folder };
      await expect(readied.once(place, makePlaceReady)).rejects.toMatchObject(failure);
      await expect(readied.once(place, makePlaceReady)).rejects.toMatchObject(failure);
    } finally {
      chmodSync(folder, 0o700);
    }
    expect([indexLock, reviewedLock].map((lock) => existsSync(lock))).toEqual([true, true]);

    await readied.once(place, makePlaceReady);
    expect([indexLock, reviewedLock].map((lock) => existsSync(lock))).toEqual([false, false]);
  });
});
