import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { type WorkStore, workUntilTold } from "@boros/application";
import { handClock, testApplication } from "@boros/application/testing";
import { type CommitId, CommitIdSchema } from "@boros/kernel";
import { SCHEMA_VERSION } from "@boros/store-sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UPDATE_TRIAL_FILE } from "../../constants.ts";
import { openUpdateBench, putFileAt, type UpdateBench } from "../../testing/update-bench.ts";
import { commitOf } from "../commit.ts";
import { SelfUpdates, takeReadyCopyOrElse } from "../self-updates.ts";
import { readTrialOfUpdate, replaceTrialOfUpdate } from "../update-trial.ts";

const DIED = "The process died.";
const UNRELATED = CommitIdSchema.parse("a".repeat(40));

const life = vi.hoisted(() => {
  const state = { stepsLeft: Number.POSITIVE_INFINITY, afterEach: () => {} };
  const refuseTheDead = () => {
    if (state.stepsLeft === 0) throw new Error("The process died.");
  };
  return {
    state,
    refuseTheDead,
    endStep: () => {
      state.stepsLeft -= 1;
      state.afterEach();
      refuseTheDead();
    },
  };
});
vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  return {
    ...fs,
    renameSync: (from: string, to: string) => {
      life.refuseTheDead();
      fs.renameSync(from, to);
      life.endStep();
    },
    rmSync: (path: string, options: object) => {
      life.refuseTheDead();
      fs.rmSync(path, options);
    },
  };
});

let bench: UpdateBench;
let previous: string;
let trialFile: string;
beforeEach(async () => {
  bench = await openUpdateBench();
  previous = `${bench.runtime.folder}.previous`;
  trialFile = join(bench.dataDir, UPDATE_TRIAL_FILE);
});
afterEach(() => {
  revive();
  bench.remove();
});

function revive(): void {
  life.state.stepsLeft = Number.POSITIVE_INFINITY;
  life.state.afterEach = () => {};
}

function startBoros(running = bench.running): SelfUpdates {
  const { store, troubles, policy, project, dataDir, runtime } = bench;
  const mortalStore: WorkStore = {
    close: () => store.close(),
    transaction: async (work) => {
      life.refuseTheDead();
      const answer = await store.transaction(work);
      life.endStep();
      return answer;
    },
  };
  const app = { store: mortalStore, troubles, policy, clock: handClock() };
  const followed = { project, running, dataDir, doctorFlags: [], rehearsalFlags: [] };
  return new SelfUpdates(app, followed, runtime);
}

async function lookOnceWith(updates: SelfUpdates): Promise<void> {
  await updates.lookAtFollowedTrunk(new AbortController().signal);
}

async function leaveCopyReady(): Promise<{ readonly tried: CommitId; readonly updates: SelfUpdates }> {
  const tried = await bench.commitToTrunk("new\n");
  const updates = startBoros();
  await lookOnceWith(updates);
  return { tried, updates };
}

function trialOf(taken: CommitId) {
  const { runtime, running } = bench;
  return {
    folder: runtime.folder,
    left: running,
    taken,
    limits: { proveWithinMinutes: 7, maxEndsBeforeProof: 1 },
    tablesOfLeft: SCHEMA_VERSION,
    timesStarted: 0,
  };
}

function whatIsOnDisk() {
  return {
    trial: readTrialOfUpdate(bench.dataDir).kind,
    runtime: commitOf(bench.runtime.folder),
    previous: commitOf(previous),
  };
}

function stagesOfTaking(taken: CommitId) {
  const { running } = bench;
  return [
    { trial: "none", runtime: running, previous: undefined },
    { trial: "open", runtime: running, previous: undefined },
    { trial: "open", runtime: undefined, previous: running },
    { trial: "open", runtime: taken, previous: running },
  ];
}

describe("the trial that a taking opens", () => {
  it("holds the folder, both commits, the limits of the policy and the version of the tables, and says that it was never started", async () => {
    const { tried, updates } = await leaveCopyReady();
    expect(readTrialOfUpdate(bench.dataDir)).toEqual({ kind: "none" });

    expect(await updates.takeReadyCopy()).toBeDefined();

    expect(readTrialOfUpdate(bench.dataDir)).toEqual({ kind: "open", trial: trialOf(tried) });
  });

  it("comes after the record of the move and before the first rename", async () => {
    const { tried, updates } = await leaveCopyReady();
    const found: object[] = [];
    life.state.afterEach = () => found.push(whatIsOnDisk());

    await updates.takeReadyCopy();

    expect(found).toEqual(stagesOfTaking(tried));
    expect(await bench.records()).toMatchObject([
      { kind: "runtimeMoved", left: bench.running, taken: tried },
    ]);
  });

  it("takes the place of the one that an earlier taking left", async () => {
    const { tried, updates } = await leaveCopyReady();
    replaceTrialOfUpdate(bench.dataDir, {
      ...trialOf(UNRELATED),
      judgeBegan: true,
      timesStarted: 2,
      endOfLastStart: { how: "it ended with exit code 1", lastPrinted: "no such module" },
      givenUp: { why: "It ended 2 times before it proved itself." },
    });

    await updates.takeReadyCopy();

    expect(readTrialOfUpdate(bench.dataDir)).toEqual({ kind: "open", trial: trialOf(tried) });
  });

  it("is not opened for a copy that a look no longer finds ready once the move is recorded", async () => {
    const { updates } = await leaveCopyReady();
    let look = Promise.resolve();
    life.state.afterEach = () => {
      life.state.afterEach = () => {};
      look = lookOnceWith(updates);
    };

    expect(await updates.takeReadyCopy()).toBeUndefined();
    await look;

    expect(readTrialOfUpdate(bench.dataDir)).toEqual({ kind: "none" });
    expect(commitOf(bench.runtime.folder)).toBe(bench.running);
  });
});

describe("a boros that dies as it takes a copy", () => {
  it.each<[string, number]>([
    ["the record of the move", 1],
    ["the trial", 2],
    ["the runtime was set aside", 3],
    ["the copy took its place", 4],
  ])("right after %s leaves no version in the runtime without its trial", async (_what, steps) => {
    const { tried, updates } = await leaveCopyReady();
    life.state.stepsLeft = steps;

    await expect(updates.takeReadyCopy()).rejects.toThrow(DIED);
    revive();

    expect(whatIsOnDisk()).toEqual(stagesOfTaking(tried)[steps - 1]);
    expect(await bench.records()).toHaveLength(1);
  });

  it.each<[string, number]>([
    ["the record of the move", 1],
    ["the trial", 2],
  ])("right after %s is followed by one that takes the copy, with one trial", async (_what, steps) => {
    const { tried, updates } = await leaveCopyReady();
    life.state.stepsLeft = steps;
    await expect(updates.takeReadyCopy()).rejects.toThrow(DIED);
    revive();

    const next = startBoros();
    await lookOnceWith(next);
    expect(await next.takeReadyCopy()).toBeDefined();

    expect(whatIsOnDisk()).toEqual(stagesOfTaking(tried).at(-1));
    expect(readTrialOfUpdate(bench.dataDir)).toEqual({ kind: "open", trial: trialOf(tried) });
  });

  it("right after the copy took its place is followed by one that leaves the trial as it is", async () => {
    const { tried, updates } = await leaveCopyReady();
    life.state.stepsLeft = 4;
    await expect(updates.takeReadyCopy()).rejects.toThrow(DIED);
    revive();

    const next = startBoros(tried);
    await lookOnceWith(next);
    expect(await next.takeReadyCopy()).toBeUndefined();

    expect(readTrialOfUpdate(bench.dataDir)).toEqual({ kind: "open", trial: trialOf(tried) });
  });
});

describe("a trial that cannot be written", () => {
  it("fails the taking before anything is renamed, and the copy is taken once it can be written", async () => {
    const { tried, updates } = await leaveCopyReady();
    const before = bench.filesOfRuntime();
    mkdirSync(trialFile);

    await expect(updates.takeReadyCopy()).rejects.toThrow("EISDIR");

    expect(bench.filesOfRuntime()).toEqual(before);
    expect(existsSync(previous)).toBe(false);
    expect(readFileSync(bench.mark, "utf8")).toBe(tried);
    expect(await bench.records()).toMatchObject([{ kind: "runtimeMoved", taken: tried }]);
    expect(bench.troubles.told.flatMap(({ wrong }) => wrong)).toEqual([]);

    rmSync(trialFile, { recursive: true });
    expect(await updates.takeReadyCopy()).toBeDefined();

    expect(whatIsOnDisk()).toEqual(stagesOfTaking(tried).at(-1));
  });
});

describe("the work of a boros that serves", () => {
  it("is told of a trial that cannot be written, and goes on without the copy", async () => {
    const { updates } = await leaveCopyReady();
    const toldBefore = bench.troubles.told.length;
    const following = { updates, startLooks: () => updates.every(1_000, () => {}) };
    const restart = vi.fn(async () => undefined);
    mkdirSync(trialFile);
    let waits = 0;

    await workUntilTold(testApplication({ troubles: bench.troubles }), {
      before: () => {},
      wait: () => {
        waits += 1;
        return waits < 2;
      },
      whenIdle: () => takeReadyCopyOrElse(following, restart, async () => undefined),
      afterFailure: "goesOn",
    });

    const trouble = { about: "the work", wrong: [expect.stringContaining("EISDIR")] };
    expect(bench.troubles.told.slice(toldBefore)).toEqual([trouble, trouble]);
    expect(restart).not.toHaveBeenCalled();
    expect(commitOf(bench.runtime.folder)).toBe(bench.running);
  });
});

describe("the trial of a taking that did not happen", () => {
  it("is closed when a rename fails and what moved is put back", async () => {
    putFileAt(join(previous, "packages"), "left.txt", "older");
    const { tried, updates } = await leaveCopyReady();
    putFileAt(`${bench.runtime.folder}.discarded`, "left.txt", "oldest");
    const found: string[] = [];
    life.state.afterEach = () => found.push(readTrialOfUpdate(bench.dataDir).kind);

    expect(await updates.takeReadyCopy()).toBeUndefined();

    expect(found).toEqual(["none", "open", "none"]);
    expect(readTrialOfUpdate(bench.dataDir)).toEqual({ kind: "none" });
    expect(commitOf(bench.runtime.folder)).toBe(bench.running);
    expect(await bench.records()).toMatchObject([
      { kind: "runtimeMoved", taken: tried },
      { kind: "updateRefused", tried, stage: "take" },
    ]);
  });
});
