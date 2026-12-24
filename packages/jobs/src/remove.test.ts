import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { removeByWayOf } from "./remove.ts";

const root = mkdtempSync(join(tmpdir(), "boros-remove-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

let cases = 0;

/** A folder of jobs with a file in a folder of its own, and a place aside, whose parent is not there yet. */
function aFolder() {
  const at = join(root, `case-${++cases}`);
  const folder = join(at, "jobs", "stream");
  mkdirSync(join(folder, "job", "tmp"), { recursive: true });
  writeFileSync(join(folder, "job", "tmp", "scratch"), "left by a gate");
  return { at, folder, aside: join(at, "removing", "stream", "jobs") };
}

describe("removing a folder of jobs by way of a place aside", () => {
  it("removes the folder with all it holds, leaves nothing aside, and leaves its neighbours", async () => {
    const { at, folder, aside } = aFolder();
    mkdirSync(join(at, "jobs", "other"));

    removeByWayOf(folder, aside);
    expect(existsSync(folder)).toBe(false);
    expect(existsSync(aside)).toBe(false);
    expect(existsSync(join(at, "jobs", "other"))).toBe(true);
  });

  it("may be asked again, and of a folder that is not there", async () => {
    const { folder, aside } = aFolder();
    removeByWayOf(folder, aside);
    removeByWayOf(folder, aside);
    expect(existsSync(folder)).toBe(false);
    expect(existsSync(aside)).toBe(false);
  });

  it("finishes a removal that was cut short after the move, also when the folder was made again since", async () => {
    const { folder, aside } = aFolder();
    mkdirSync(join(aside, "job"), { recursive: true });
    writeFileSync(join(aside, "job", "output.log"), "moved aside");

    removeByWayOf(folder, aside);
    expect(existsSync(folder)).toBe(false);
    expect(existsSync(aside)).toBe(false);

    mkdirSync(join(aside, "job"), { recursive: true });
    removeByWayOf(folder, aside);
    expect(existsSync(aside)).toBe(false);
  });

  it("fails, and keeps the folder, when the folder cannot be moved for another reason than that it is gone", async () => {
    const { folder } = aFolder();

    expect(() => removeByWayOf(folder, join(folder, "inside"))).toThrow();
    expect(readFileSync(join(folder, "job", "tmp", "scratch"), "utf8")).toBe("left by a gate");
  });
});
