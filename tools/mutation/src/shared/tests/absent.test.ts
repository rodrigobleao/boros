import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  isAnythingAtPath,
  isNameTaken,
  isNoSuchProcess,
  isNothingThere,
  unlessNothingThere,
} from "../absent.ts";

const folder = mkdtempSync(join(tmpdir(), "boros-absent-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const failureWithCode = (code: unknown): Error =>
  Object.assign(new Error(`failed with ${String(code)}`), { code });

describe("a failure that means nothing is there", () => {
  it.each(["ENOENT", "ENOTDIR"])("is one that says %s", (code) => {
    expect(isNothingThere(failureWithCode(code))).toBe(true);
  });

  it.each([
    ["a file that cannot be read", failureWithCode("EACCES")],
    ["a folder in place of a file", failureWithCode("EISDIR")],
    ["a failure with no code", new Error("ENOENT")],
    ["something thrown that is no failure", { code: "ENOENT" }],
  ])("is not %s", (_what, thrown) => {
    expect(isNothingThere(thrown)).toBe(false);
  });
});

describe("a failure that means a process is gone", () => {
  it("is one that says ESRCH", () => {
    expect(isNoSuchProcess(failureWithCode("ESRCH"))).toBe(true);
  });

  it.each([failureWithCode("EPERM"), failureWithCode("ENOENT"), { code: "ESRCH" }])(
    "is not any other: %s",
    (thrown) => {
      expect(isNoSuchProcess(thrown)).toBe(false);
    },
  );
});

describe("a failure that means a name is taken", () => {
  it("is one that says EEXIST", () => {
    expect(isNameTaken(failureWithCode("EEXIST"))).toBe(true);
  });

  it.each([failureWithCode("EACCES"), failureWithCode("ENOENT"), { code: "EEXIST" }])(
    "is not any other: %s",
    (thrown) => {
      expect(isNameTaken(thrown)).toBe(false);
    },
  );
});

describe("what is read unless nothing is there", () => {
  it("is what was read", () => {
    expect(unlessNothingThere(() => "read", "none")).toBe("read");
  });

  it("is the other answer when nothing is there", () => {
    expect(
      unlessNothingThere(() => {
        throw failureWithCode("ENOENT");
      }, "none"),
    ).toBe("none");
  });

  it("lets any other failure go up", () => {
    const failure = failureWithCode("EACCES");

    expect(() =>
      unlessNothingThere(() => {
        throw failure;
      }, "none"),
    ).toThrow(failure);
  });
});

describe("whether something is at a path", () => {
  it("is yes for a file and a folder, and no for a path that is not there", () => {
    writeFileSync(join(folder, "file"), "");
    mkdirSync(join(folder, "folder"));

    expect(isAnythingAtPath(join(folder, "file"))).toBe(true);
    expect(isAnythingAtPath(join(folder, "folder"))).toBe(true);
    expect(isAnythingAtPath(join(folder, "nothing"))).toBe(false);
    expect(isAnythingAtPath(join(folder, "file", "under-a-file"))).toBe(false);
  });

  it("fails for a path that cannot be looked at", () => {
    symlinkSync("loop", join(folder, "loop"));

    expect(() => isAnythingAtPath(join(folder, "loop"))).toThrow("ELOOP");
  });
});
