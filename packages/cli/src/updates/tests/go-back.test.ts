import { execFileSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { TEXT_WITH_KEY, TEXT_WITH_MARK } from "@boros/application/testing";
import { InstantSchema } from "@boros/kernel";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type PutBackBench, preparePutBackIn } from "../../testing/put-backs.ts";
import { openUpdateBench, scriptThatAnswersFindings, type UpdateBench } from "../../testing/update-bench.ts";
import { commitOf } from "../commit.ts";
import type { RuntimeOfBoros } from "../self-updates.ts";

const NOW = InstantSchema.parse(1_000);
const AT_WORK = { pid: 4_000_001, startedAt: "earlier" };
const WHY_NOT_RENAMED = "The folder is held.";
const WRONG = "It ended 3 times before it proved itself.\nno such module";
const FAILED_TRIAL = { stage: "trial", printed: WRONG, kept: "start" } as const;

const ofThisBoros = vi.hoisted((): { runtime?: RuntimeOfBoros } => ({}));
vi.mock("../self-updates.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../self-updates.ts")>()),
  get RUNTIME_OF_THIS_BOROS() {
    return ofThisBoros.runtime;
  },
}));

vi.mock("@boros/jobs", async (actual) => ({
  ...(await actual<object>()),
  startOf: (pid: number) => Promise.resolve(pid === AT_WORK.pid ? AT_WORK.startedAt : undefined),
}));

const renames = vi.hoisted((): { made: number; failing: number | undefined } => ({
  made: 0,
  failing: undefined,
}));
vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  return {
    ...fs,
    renameSync: (from: string, to: string) => {
      renames.made += 1;
      if (renames.made === renames.failing) throw new Error(WHY_NOT_RENAMED);
      fs.renameSync(from, to);
    },
  };
});

let bench: UpdateBench;
let putBacks: PutBackBench;
beforeEach(async () => {
  bench = await openUpdateBench();
  putBacks = preparePutBackIn(bench);
  ofThisBoros.runtime = { ...bench.runtime, folder: putBacks.previous };
});
afterEach(() => {
  vi.restoreAllMocks();
  renames.failing = undefined;
  bench.remove();
});

function shortOf(commit: string): string {
  return commit.slice(0, 10);
}

describe("going back from a version whose trial failed", () => {
  it("puts the folder it is handed back, when the boros that asks runs from the folder of the previous version", async () => {
    const { running, runtime } = bench;
    const before = bench.filesOfRuntime();
    const taken = await putBacks.moveRuntime("new\n");

    expect(await putBacks.goBack(FAILED_TRIAL)).toEqual({ kind: "wentBack" });

    expect(bench.filesOfRuntime()).toEqual(before);
    expect(existsSync(putBacks.previous)).toBe(false);
    expect(commitOf(putBacks.discarded)).toBe(taken);
    expect(putBacks.said[0]).toBe(`commit ${shortOf(running)} runs from now on, in ${runtime.folder}`);
  });

  it("records the stage and what was wrong, and that commit is not tried again", async () => {
    const { running } = bench;
    const taken = await putBacks.moveRuntime("new\n");

    await putBacks.goBack(FAILED_TRIAL);

    expect(await bench.records()).toEqual([
      { kind: "runtimeMoved", left: running, taken, at: NOW },
      { kind: "updateRefused", running, tried: taken, stage: "trial", said: WRONG, at: NOW },
    ]);
    const calls = bench.callsOfPrograms();
    await bench.look();
    expect(bench.callsOfPrograms()).toEqual(calls);
    expect(existsSync(bench.copy)).toBe(false);
  });

  it("is told by each look of the boros that runs again, with what was wrong from its start", async () => {
    const taken = await putBacks.moveRuntime("new\n");
    await putBacks.goBack(FAILED_TRIAL);
    const toldBefore = bench.troubles.told.length;

    await bench.look();
    await bench.look();

    const told = {
      about: "the commits that this boros refused to move to",
      wrong: [
        `This boros was not updated: commit ${shortOf(taken)} was taken and did not prove itself, and ${shortOf(bench.running)} runs again. It said: It ended 3 times before it proved itself. no such module`,
      ],
    };
    expect(bench.troubles.told.slice(toldBefore)).toEqual([told, told]);
  });

  it.each([
    ["start", /^first\nx+$/],
    ["end", /^last$/],
  ] as const)(
    "keeps the %s of what was wrong when that is the part it is told to keep",
    async (kept, part) => {
      await putBacks.moveRuntime("new\n");
      const printed = `first\n${"x".repeat(3_000)}\nlast`;

      await putBacks.goBack({ stage: "trial", printed, kept });

      expect((await bench.records()).at(-1)).toMatchObject({
        stage: "trial",
        said: expect.stringMatching(part),
      });
    },
  );

  it("records a mark in place of a line of what was wrong that holds a key", async () => {
    await putBacks.moveRuntime("new\n");

    await putBacks.goBack({ ...FAILED_TRIAL, printed: TEXT_WITH_KEY });

    expect((await bench.records()).at(-1)).toMatchObject({ stage: "trial", said: TEXT_WITH_MARK });
  });
});

describe("going back answers that nothing moved, and why", () => {
  it.each<[string, () => void, () => string]>([
    [
      "the previous version is missing",
      () => rmSync(putBacks.previous, { recursive: true }),
      () =>
        `the last recorded move kept commit ${shortOf(bench.running)} in ${putBacks.previous}, where there is no commit that git can read now`,
    ],
    [
      "the previous version is at another commit",
      () => {
        execFileSync("git", ["-C", putBacks.previous, "pull", "--quiet", "origin", "main"]);
      },
      () =>
        `the last recorded move kept commit ${shortOf(bench.running)} in ${putBacks.previous}, where there is commit ${shortOf(commitOf(putBacks.previous) ?? "")} now`,
    ],
    [
      "the doctor of the previous version refuses",
      () => {
        const wrong = { name: "database", status: "wrong", seen: "The database is newer." };
        bench.writePrograms({ node: `${scriptThatAnswersFindings(wrong)}\nexit 1` });
      },
      () =>
        `the doctor of the previous version, commit ${shortOf(bench.running)} in ${putBacks.previous}, did not say that it can work here:\n  database: The database is newer.`,
    ],
  ])("when %s, with nothing recorded", async (_what, spoilPreviousVersion, why) => {
    await putBacks.moveRuntime("new\n");
    spoilPreviousVersion();
    const versions = putBacks.bothVersions();
    const records = await bench.records();

    expect(await putBacks.goBack(FAILED_TRIAL)).toEqual({ kind: "nothingMoved", why: why() });

    expect(putBacks.bothVersions()).toEqual(versions);
    expect(await bench.records()).toEqual(records);
    expect(putBacks.said).toEqual([]);
  });

  it.each([1, 2])(
    "when its rename number %d failed and was undone, with the stage and what was wrong recorded before it",
    async (nth) => {
      const taken = await putBacks.moveRuntime("new\n");
      const versions = putBacks.bothVersions();
      renames.made = 0;
      renames.failing = nth;

      expect(await putBacks.goBack(FAILED_TRIAL)).toEqual({
        kind: "nothingMoved",
        why: `${WHY_NOT_RENAMED}; once that is mended, put-back can be asked again`,
      });

      expect(putBacks.bothVersions()).toEqual(versions);
      expect((await bench.records()).at(-1)).toMatchObject({ tried: taken, stage: "trial", said: WRONG });
      expect(putBacks.said).toEqual([]);
    },
  );
});

it("going back answers that it did, and that the boros at work was not seen to end", async () => {
  const { running, runtime } = bench;
  const taken = await putBacks.moveRuntime("new\n");
  putBacks.writeLockOf(AT_WORK);
  const killProcess = process.kill.bind(process);
  vi.spyOn(process, "kill").mockImplementation((pid, signal) => {
    if (pid !== AT_WORK.pid) return killProcess(pid, signal);
    throw Object.assign(new Error("kill EPERM"), { code: "EPERM" });
  });

  expect(await putBacks.goBack(FAILED_TRIAL)).toEqual({
    kind: "wentBackWithBorosUnended",
    why: `the previous version was put back, but the boros at work, process ${AT_WORK.pid}, was not seen to end: kill EPERM; it runs commit ${shortOf(taken)} until it ends, so end it by hand`,
  });

  expect(commitOf(runtime.folder)).toBe(running);
  expect(commitOf(putBacks.discarded)).toBe(taken);
});
