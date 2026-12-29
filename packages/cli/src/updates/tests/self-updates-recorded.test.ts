import { existsSync, readFileSync } from "node:fs";
import type { WorkStore } from "@boros/application";
import { handClock } from "@boros/application/testing";
import { type CommitId, InstantSchema } from "@boros/kernel";
import { gitOutput } from "@boros/workspace-git";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openUpdateBench, type UpdateBench } from "../../testing/update-bench.ts";
import { commitOf } from "../commit.ts";
import { SelfUpdates } from "../self-updates.ts";

const NOW = InstantSchema.parse(1_000);

let bench: UpdateBench;
let previous: string;
let beforeWrite: () => Promise<void>;
let afterWrite: () => Promise<void>;
beforeEach(async () => {
  bench = await openUpdateBench();
  previous = `${bench.runtime.folder}.previous`;
  beforeWrite = async () => {};
  afterWrite = async () => {};
});
afterEach(() => bench.remove());

function startBorosWithStoreUnderTest(): SelfUpdates {
  const { store, troubles, policy, project, running, dataDir, runtime } = bench;
  const storeUnderTest: WorkStore = {
    close: () => store.close(),
    transaction: (work) =>
      store
        .transaction(async (tx) => {
          const answer = await work(tx);
          await beforeWrite();
          return answer;
        })
        .then(async (answer) => {
          await afterWrite();
          return answer;
        }),
  };
  const app = { store: storeUnderTest, troubles, policy, clock: handClock() };
  const followed = { project, running, dataDir, doctorFlags: [], rehearsalFlags: [] };
  return new SelfUpdates(app, followed, runtime);
}

function lookOnceWith(updates: SelfUpdates): Promise<void> {
  return updates.lookAtFollowedTrunk(new AbortController().signal);
}

async function leaveCopyReady(): Promise<{ readonly tried: CommitId; readonly updates: SelfUpdates }> {
  const tried = await bench.commitToTrunk("new\n");
  const updates = startBorosWithStoreUnderTest();
  await lookOnceWith(updates);
  return { tried, updates };
}

function moveTo(taken: CommitId) {
  return { kind: "runtimeMoved", left: bench.running, taken, at: NOW };
}

describe("a ready copy whose move cannot be recorded", () => {
  it("is not taken, is not refused, and is taken once the move can be recorded", async () => {
    const { tried, updates } = await leaveCopyReady();
    const before = bench.filesOfRuntime();
    const failure = new Error("The disk is full.");
    beforeWrite = async () => {
      throw failure;
    };

    await expect(updates.takeReadyCopy()).rejects.toThrow(failure);

    expect(bench.filesOfRuntime()).toEqual(before);
    expect(existsSync(previous)).toBe(false);
    expect(readFileSync(bench.mark, "utf8")).toBe(tried);
    expect(await bench.records()).toEqual([]);

    beforeWrite = async () => {};
    expect(await updates.takeReadyCopy()).toBeDefined();

    expect(commitOf(bench.runtime.folder)).toBe(tried);
    expect(await bench.records()).toEqual([moveTo(tried)]);
  });
});

describe("a ready copy whose move was recorded", () => {
  it("has not been moved yet by then, so that a boros that dies leaves no move without its record", async () => {
    const { tried, updates } = await leaveCopyReady();
    const before = bench.filesOfRuntime();
    const died = new Error("The process died after the move was recorded.");
    afterWrite = async () => {
      throw died;
    };

    await expect(updates.takeReadyCopy()).rejects.toThrow(died);

    expect(bench.filesOfRuntime()).toEqual(before);
    expect(existsSync(previous)).toBe(false);
    expect(await bench.records()).toEqual([moveTo(tried)]);

    afterWrite = async () => {};
    const next = startBorosWithStoreUnderTest();
    await lookOnceWith(next);
    expect(await next.takeReadyCopy()).toBeDefined();

    expect(commitOf(bench.runtime.folder)).toBe(tried);
    expect(commitOf(previous)).toBe(bench.running);
    expect(await bench.records()).toEqual([moveTo(tried), moveTo(tried)]);
  });

  it.each<[string, () => Promise<CommitId>, boolean]>([
    ["it is at a newer commit, whose copy is ready then", () => bench.commitToTrunk("newer\n"), true],
    [
      "it is back at the commit that runs",
      async () => {
        await gitOutput(bench.repository, ["update-ref", "refs/heads/main", bench.running]);
        return bench.running;
      },
      false,
    ],
  ])(
    "is left when a look finds the trunk elsewhere while the move is recorded: %s",
    async (_where, moveTrunk, readyAgain) => {
      const { tried, updates } = await leaveCopyReady();
      const before = bench.filesOfRuntime();
      let trunk: CommitId | undefined;
      afterWrite = async () => {
        afterWrite = async () => {};
        trunk = await moveTrunk();
        await lookOnceWith(updates);
      };

      expect(await updates.takeReadyCopy()).toBeUndefined();

      expect(bench.filesOfRuntime()).toEqual(before);
      expect(existsSync(previous)).toBe(false);
      expect(await bench.records()).toEqual([moveTo(tried)]);
      expect(bench.troubles.told.flatMap(({ wrong }) => wrong)).toEqual([]);

      expect((await updates.takeReadyCopy()) !== undefined).toBe(readyAgain);
      expect(commitOf(bench.runtime.folder)).toBe(trunk);
    },
  );
});
