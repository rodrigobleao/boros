import { mkdirSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { makeEmptyTemporaryFolderOfJob, removeTemporaryFolderOfJob } from "../index.ts";
import { FOLDER_OF_JOB, NAME_OF_ITS_TEMPORARY_FOLDER, temporaryPlace } from "../testing/temporary-place.ts";

const meanwhile = vi.hoisted(
  (): Record<"beforeMaking" | "beforeOpening", (path: unknown) => void> => ({
    beforeMaking: () => {},
    beforeOpening: () => {},
  }),
);
vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  return {
    ...fs,
    mkdirSync: (...asked: Parameters<typeof fs.mkdirSync>) => {
      meanwhile.beforeMaking(asked[0]);
      return fs.mkdirSync(...asked);
    },
    chmodSync: (...asked: Parameters<typeof fs.chmodSync>) => {
      meanwhile.beforeOpening(asked[0]);
      fs.chmodSync(...asked);
    },
  };
});

const place = temporaryPlace();
afterEach(() => {
  meanwhile.beforeMaking = () => {};
  meanwhile.beforeOpening = () => {};
});

const make = () => makeEmptyTemporaryFolderOfJob(FOLDER_OF_JOB, "a gate");
const remove = () => removeTemporaryFolderOfJob(FOLDER_OF_JOB, "a gate");

function actOnceBeforeMakingOwn(act: () => void): void {
  meanwhile.beforeMaking = (path) => {
    if (path !== place.own) return;
    meanwhile.beforeMaking = () => {};
    act();
  };
}

function openedWhileAnotherRemovesOwnAt(moment: string): unknown[] {
  const opened: unknown[] = [];
  meanwhile.beforeOpening = (path) => {
    opened.push(path);
    if (path === moment) rmSync(place.own, { recursive: true });
  };
  remove();
  return opened;
}

describe("the temporary folder of a job, when another acts on its name at the same moment", () => {
  it("is refused when a link appears between the look and the making, and the link is not followed", () => {
    actOnceBeforeMakingOwn(() => symlinkSync(place.target, place.own));
    expect(make).toThrow(expect.objectContaining({ code: "EEXIST", path: place.own }));
    expect(readlinkSync(place.own)).toBe(place.target);
    expect(readFileSync(join(place.target, "kept"), "utf8")).toBe("as it was");
  });

  it("is refused when a folder appears between the look and the making, which is left as it is", () => {
    actOnceBeforeMakingOwn(() => place.leaveFolderWithFile(place.own));
    expect(make).toThrow(expect.objectContaining({ code: "EEXIST", path: place.own }));
    expect(readdirSync(place.own)).toEqual(["kept"]);
  });

  it("is no failure when another removes the folder at the same moment", () => {
    mkdirSync(place.own);
    expect(openedWhileAnotherRemovesOwnAt(place.own)).toEqual([place.own]);
    expect(readdirSync(place.temporary)).toEqual([]);
  });

  it("is no failure when another removes it while a folder in it is opened", () => {
    const inner = join(place.own, "inner");
    mkdirSync(inner, { recursive: true });
    expect(openedWhileAnotherRemovesOwnAt(inner)).toEqual([place.own, inner]);
    expect(readdirSync(place.temporary)).toEqual([]);
  });

  it("is not taken for gone when it cannot be opened for its owner", () => {
    mkdirSync(place.own);
    meanwhile.beforeOpening = () => {
      throw new Error("The mode cannot be changed.");
    };
    expect(remove).toThrow(new Error("The mode cannot be changed."));
    expect(readdirSync(place.temporary)).toEqual([NAME_OF_ITS_TEMPORARY_FOLDER]);
  });
});
