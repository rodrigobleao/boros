import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  makeEmptyTemporaryFolderOfJob,
  removeTemporaryFolderOfJob,
  TemporaryFolderRefused,
  temporaryFolderOfJob,
} from "../index.ts";
import { FOLDER_OF_JOB, NAME_OF_ITS_TEMPORARY_FOLDER, temporaryPlace } from "../testing/temporary-place.ts";

const place = temporaryPlace();
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const modeOf = (path: string) => statSync(path).mode & 0o777;

const refusalOf = (whoseFolder: string, whatIsThere: string) =>
  new TemporaryFolderRefused(
    `${place.own} is the place of the temporary folder of ${whoseFolder}, and what is there is ${whatIsThere}. boros left it as it is: see whose it is and take it away.`,
  );

function leaveClosedFoldersIn(folder: string): void {
  const inner = join(folder, "outer", "inner");
  mkdirSync(inner, { recursive: true });
  writeFileSync(join(inner, "draft"), "of a dead boros");
  chmodSync(inner, 0o500);
  chmodSync(join(folder, "outer"), 0o000);
}

describe("the name of the temporary folder of a job", () => {
  it("is directly in the one of the machine, boros- and 16 characters of the digest of the whole path of the folder of the job", () => {
    expect(temporaryFolderOfJob(FOLDER_OF_JOB)).toBe(join(place.temporary, NAME_OF_ITS_TEMPORARY_FOLDER));
    expect(temporaryFolderOfJob("/data/evidence/stream-1/round-2/1-tests")).toBe(
      join(place.temporary, "boros-b0cf87614b74ca2e"),
    );
  });
});

describe("the temporary folder that is made for a job", () => {
  it("is empty and open to its owner alone, where there was none", () => {
    makeEmptyTemporaryFolderOfJob(FOLDER_OF_JOB, "a gate");
    expect(readdirSync(place.temporary)).toEqual([NAME_OF_ITS_TEMPORARY_FOLDER]);
    expect(readdirSync(place.own)).toEqual([]);
    expect(modeOf(place.own)).toBe(0o700);
  });

  it("is made anew where an earlier one was left, with folders in it that nobody may write in", () => {
    mkdirSync(place.own);
    leaveClosedFoldersIn(place.own);
    chmodSync(place.own, 0o555);

    makeEmptyTemporaryFolderOfJob(FOLDER_OF_JOB, "a gate");
    expect(readdirSync(place.own)).toEqual([]);
    expect(modeOf(place.own)).toBe(0o700);
  });
});

describe("the temporary folder that is removed", () => {
  it("goes with folders in it that nobody may write in, and removing it again is no failure", () => {
    mkdirSync(place.own);
    leaveClosedFoldersIn(place.own);
    for (const _time of ["first", "second"]) {
      removeTemporaryFolderOfJob(FOLDER_OF_JOB, "a gate");
      expect(readdirSync(place.temporary)).toEqual([]);
    }
  });

  it("goes with a link in it, whose target keeps its files and its mode", () => {
    mkdirSync(place.own);
    symlinkSync(place.target, join(place.own, "link"));
    removeTemporaryFolderOfJob(FOLDER_OF_JOB, "a gate");
    expect(readdirSync(place.temporary)).toEqual([]);
    expect(readdirSync(place.target)).toEqual(["kept"]);
    expect(modeOf(place.target)).toBe(0o750);
  });
});

describe.each([
  ["made", makeEmptyTemporaryFolderOfJob],
  ["removed", removeTemporaryFolderOfJob],
])("what has the name of the temporary folder of a job, when that is %s", (_what, actOnFolder) => {
  it("is refused when it is a link, which is neither followed nor taken away", () => {
    symlinkSync(place.target, place.own);
    expect(() => actOnFolder(FOLDER_OF_JOB, "a gate")).toThrow(refusalOf("a gate", "a link"));
    expect(readlinkSync(place.own)).toBe(place.target);
    expect(readFileSync(join(place.target, "kept"), "utf8")).toBe("as it was");
    expect(modeOf(place.target)).toBe(0o750);
  });

  it("is refused when it is a file, which stays, in the words of whoever asks", () => {
    writeFileSync(place.own, "of someone", { mode: 0o640 });
    expect(() => actOnFolder(FOLDER_OF_JOB, "a run")).toThrow(refusalOf("a run", "not a folder"));
    expect(readFileSync(place.own, "utf8")).toBe("of someone");
    expect(modeOf(place.own)).toBe(0o640);
  });

  it.each<[string, (owner: number) => void]>([
    ["is of another user", (owner) => vi.spyOn(process, "getuid").mockReturnValue(owner + 1)],
    [
      "cannot be told to be of this user",
      () => vi.stubGlobal("process", Object.create(process, { getuid: { value: undefined } })),
    ],
  ])("is refused when it is a folder that %s, which keeps its files and its mode", (_whose, pretend) => {
    place.leaveFolderWithFile(place.own);
    pretend(lstatSync(place.own).uid);
    expect(() => actOnFolder(FOLDER_OF_JOB, "a gate")).toThrow(
      refusalOf("a gate", "a folder of another user"),
    );
    expect(readdirSync(place.own)).toEqual(["kept"]);
    expect(modeOf(place.own)).toBe(0o750);
  });
});
