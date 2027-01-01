import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { explainWhyFolderIsRefused, explainWhyPathIsRefused, isLinkItself } from "../places-of-paths.ts";

const record = "/data/known-places/1.json";

let root = "";
let real = "";
let link = "";
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "boros-places-")));
  real = join(root, "real");
  link = join(root, "link");
  mkdirSync(join(real, "workspace"), { recursive: true });
  symlinkSync(real, link);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("what to do about a refused path, without a path of the machine", () => {
  const whatToDo = (held: { place: string | null; record?: string; namedIn?: "the policy" }) =>
    explainWhyPathIsRefused({ named: "~/link", path: link, ...held })?.whatToDoWithoutPaths;

  it("is not said of a path that leads to its place", () => {
    expect(explainWhyPathIsRefused({ named: "~/link", path: link, place: real })).toBeUndefined();
  });

  it("says the same as the refusal, with words for the place and for the record", () => {
    const place = join(root, "before");
    expect(whatToDo({ place, record, namedIn: "the policy" })).toBe(
      "put the folder back where it was, or, if you moved it, name its real path in the policy, or remove the file that keeps its place to keep the old name, and start boros again",
    );
    expect(whatToDo({ place, namedIn: "the policy" })).toBe(
      "put the folder back where it was, or, if you moved it, name its real path in the policy and start boros again",
    );
    expect(whatToDo({ place })).toBe("put the folder back where it was");
  });

  it("says so too of a path that had no place to be told", () => {
    expect(whatToDo({ place: null, record, namedIn: "the policy" })).toBe(
      "put the folder back and remove the file that keeps its place, or name its real path in the policy, and start boros again",
    );
    expect(whatToDo({ place: null })).toBe("put the folder back, or start boros again");
  });

  it("says so too of a folder that boros made, with the record only when a folder above it moved", () => {
    const below = join(link, "workspace");
    expect(explainWhyFolderIsRefused(real, real, record)).toBeUndefined();
    expect(explainWhyFolderIsRefused(below, below, record)?.whatToDoWithoutPaths).toBe(
      "take away what is there and put the folder back, or, if you moved a folder above it, remove the file that keeps its place and start boros again",
    );
    expect(explainWhyFolderIsRefused(link, link, record)?.whatToDoWithoutPaths).toBe(
      "take away what is there and put the folder back",
    );
  });
});

describe("a name that is itself a link", () => {
  it("is one whose last part is a link, and not one below a link, a folder, or a name where nothing is", () => {
    const file = join(root, "file");
    writeFileSync(file, "");
    expect(isLinkItself(link)).toBe(true);
    const others = [join(link, "workspace"), real, file, join(file, "below"), join(root, "nowhere")];
    expect(others.map(isLinkItself)).toEqual([false, false, false, false, false]);
  });
});
