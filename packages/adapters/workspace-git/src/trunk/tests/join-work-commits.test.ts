import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { gitOutput } from "../../shared/git.ts";
import { type Change, type ClashingWork, makeClashingWork } from "../../testing/clashing-work.ts";
import { fileAt, parentsIn, subjectsOf, watchingGit, writtenIn } from "../../testing/index.ts";
import { joinWorkWithTrunk } from "../join-work.ts";

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

const root = mkdtempSync(join(tmpdir(), "boros-join-work-commits-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const LIST = "a\nb\nc\nd\ne\nf\ng\nh\n";
const NOTHING = { kind: "nothing_joined" };
const TEMPORARY_VARIABLE = "TMPDIR";
const temporaryOfTheMachine = process.env[TEMPORARY_VARIABLE];

let cases = 0;
let folder: string;
let unwatch = () => {};

beforeEach(() => {
  folder = join(root, `case-${++cases}`);
  mkdirSync(join(folder, "temporary"), { recursive: true });
  process.env[TEMPORARY_VARIABLE] = join(folder, "temporary");
});

afterEach(() => {
  unwatch();
  unwatch = () => {};
  if (temporaryOfTheMachine === undefined) delete process.env[TEMPORARY_VARIABLE];
  else process.env[TEMPORARY_VARIABLE] = temporaryOfTheMachine;
});

function clashOf(start: Change, onTrunk: Change, ...ofStream: readonly Change[]): Promise<ClashingWork> {
  return makeClashingWork(folder, start, onTrunk, ...ofStream);
}

async function joinOf(sides: ClashingWork, generated: readonly string[] = []) {
  const joined = await joinWorkWithTrunk(sides.checkout, generated, sides);
  if (joined.kind !== "joined") throw new Error("Nothing was joined.");
  return joined;
}

describe("the commits of a stream that is joined with the trunk", () => {
  const start = { "list.txt": LIST, "notes.txt": "n\n" };
  const onTrunk = { "list.txt": LIST.replace("b\n", "b\nt\n").replace("g\n", "G\n") };
  const steps = [
    { "list.txt": LIST.replace("b\n", "b\ns\n") },
    { "notes.txt": "n\nmore\n" },
    { "list.txt": LIST.replace("b\n", "b\ns\n").replace("h\n", "H\n") },
  ];

  it("are made again one by one, each as it was written, when two of them clash", async () => {
    const sides = await clashOf(start, onTrunk, ...steps);

    const { head, places } = await joinOf(sides);
    const range = `${sides.trunk}..${head}`;
    const made = await writtenIn(sides.repository, range);
    expect(made).toEqual(await writtenIn(sides.repository, `${sides.base}..${sides.work}`));
    expect(made.map(([by, written, committed]) => [by, written, committed])).toEqual(
      [3, 4, 5].map((day) => [
        "An agent <agent@example.com>",
        `2026-03-0${day}T10:00:00Z`,
        `2026-03-0${day}T11:00:00Z`,
      ]),
    );
    const commits = await parentsIn(sides.repository, range);
    expect(commits.map(([, parent]) => parent)).toEqual([
      sides.trunk,
      ...commits.slice(0, -1).map(([id]) => id),
    ]);
    expect(commits.at(-1)?.[0]).toBe(head);
    expect(await fileAt(sides.repository, `${head}~2`, "list.txt")).toBe("a\nb\nt\ns\nc\nd\ne\nf\nG\nh");
    expect(await fileAt(sides.repository, head, "list.txt")).toBe("a\nb\nt\ns\nc\nd\ne\nf\nG\nH");
    expect(places.map(({ line, result }) => [line, result])).toEqual([
      [3, "t\ns\n"],
      [9, "G\nH\n"],
    ]);
  });

  it("are the same commits whoever makes them again and whenever", async () => {
    const sides = await clashOf(start, onTrunk, ...steps);
    const once = await joinOf(sides);

    unwatch = watchingGit(join(folder, "watching"), {
      before: `case "$GIT_COMMITTER_DATE" in "") export GIT_COMMITTER_DATE=2030-01-01T00:00:00Z ;; esac`,
    });
    expect(await joinWorkWithTrunk(sides.checkout, [], sides)).toEqual(once);
  });

  it("move no branch, and leave the workspace, its index and the temporary folder as they were", async () => {
    const sides = await clashOf(start, onTrunk, ...steps);
    const path = sides.checkout.workTree;
    writeFileSync(join(path, "loose.txt"), "loose\n");
    writeFileSync(join(path, "notes.txt"), "staged\n");
    await gitOutput(path, ["add", "notes.txt"]);
    const lookAround = async () => ({
      refs: await gitOutput(sides.repository, ["for-each-ref"]),
      status: await gitOutput(path, ["status", "--porcelain", "--branch"]),
      files: readdirSync(path),
    });
    const before = await lookAround();

    await joinOf(sides);
    expect(await lookAround()).toEqual(before);
    expect(readdirSync(join(folder, "temporary"))).toEqual([]);
  });

  it("are joined in no file when one of them clashes on a line that a later one put back", async () => {
    const sides = await clashOf(
      { "list.txt": LIST, "good.txt": "a\n" },
      { "list.txt": LIST.replace("d\n", "T\n"), "good.txt": "a\nt\n" },
      { "list.txt": LIST.replace("d\n", "S\n") },
      { "list.txt": LIST, "good.txt": "a\ns\n" },
    );

    expect(await joinWorkWithTrunk(sides.checkout, [], sides)).toEqual(NOTHING);
  });

  it("are joined in no file when one of them clashes in a file that the project names in `generated`", async () => {
    const sides = await clashOf(
      { "lock.yaml": "a\n", "good.txt": "a\n" },
      { "lock.yaml": "a\nt\n", "good.txt": "a\nt\n" },
      { "lock.yaml": "a\ns\n" },
      { "lock.yaml": "a\n", "good.txt": "a\ns\n" },
    );

    expect(await joinWorkWithTrunk(sides.checkout, ["lock.yaml"], sides)).toEqual(NOTHING);
    expect((await joinOf(sides)).files).toEqual(["good.txt"]);
  });

  it("name no place when the whole work clashes in none, though one of them did", async () => {
    const sides = await clashOf(
      { "list.txt": "a\n", "more.txt": "m\n" },
      { "list.txt": "a\nt\n" },
      { "list.txt": "a\ns\n" },
      { "list.txt": "a\n", "more.txt": "M\n" },
    );

    const { head, files, places } = await joinOf(sides);
    expect({ files, places }).toEqual({ files: [], places: [] });
    expect(await fileAt(sides.repository, head, "list.txt")).toBe("a\nt");
    expect(await fileAt(sides.repository, head, "more.txt")).toBe("M");
    expect(await subjectsOf(sides.repository, `${sides.trunk}..${head}`)).toEqual(["Step 2", "Step 1"]);
  });
});

describe("the work of a stream whose commits clash", () => {
  it("is joined in no file when its commits, joined one by one, end with other files than the whole work", async () => {
    const sides = await clashOf(
      { "list.txt": "a\n", "good.txt": "a\n" },
      { "list.txt": "a\nx\n", "good.txt": "a\nt\n" },
      { "list.txt": "a\nx\n", "good.txt": "a\ns\n" },
      { "list.txt": "a\nx\ny\n" },
    );

    expect(await joinWorkWithTrunk(sides.checkout, [], sides)).toEqual(NOTHING);
  });

  it("fails with what git said when git cannot merge, and is not called a clash", async () => {
    const sides = await clashOf({ "list.txt": "a\n" }, { "list.txt": "a\nt\n" }, { "list.txt": "a\ns\n" });
    unwatch = watchingGit(join(folder, "watching"), {
      before: `case "$*" in *" merge-tree "*" ${sides.trunk} ${sides.work}") echo "fatal: no room left" >&2; exit 128 ;; esac`,
    });

    await expect(joinWorkWithTrunk(sides.checkout, [], sides)).rejects.toThrow(
      `The work at ${sides.work} could not be joined with the trunk at ${sides.trunk}. Git said: fatal: no room left`,
    );
  });
});
