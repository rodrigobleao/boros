import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { workUntilTold } from "@boros/application";
import { type FakeEnding, TEST_PROJECT, testApplication } from "@boros/application/testing";
import { CommitIdSchema, InstantSchema } from "@boros/kernel";
import { gitOutput } from "@boros/workspace-git";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RequestSchema, submit } from "../../commands/commands.ts";
import { waitOnTheClockUntil } from "../../testing/clock-wait.ts";
import { openUpdateBench, putFileAt, type UpdateBench } from "../../testing/update-bench.ts";
import { commitOf } from "../commit.ts";
import {
  FOLLOWED_TRUNK_LOOK_EVERY_MS,
  followTrunkWhileServing,
  type SelfUpdates,
  type TrunkFollowing,
  takeReadyCopyOrElse,
} from "../self-updates.ts";

const NOW = InstantSchema.parse(1_000);
const UNRELATED = CommitIdSchema.parse("a".repeat(40));
const DONE: FakeEnding = { kind: "succeeded", summary: "done" };

let bench: UpdateBench;
let previous: string;
let discarded: string;
beforeEach(async () => {
  bench = await openUpdateBench();
  previous = `${bench.runtime.folder}.previous`;
  discarded = `${bench.runtime.folder}.discarded`;
});
afterEach(() => bench.remove());

function followTrunkOfBench(): TrunkFollowing {
  const { store, troubles, policy, project, runtime, running, dataDir } = bench;
  const app = { store, troubles, policy, clock: { now: () => NOW } };
  const flags = { doctorFlags: [], rehearsalFlags: [] };
  const followed = { project, ...flags, runtime, everyMs: FOLLOWED_TRUNK_LOOK_EVERY_MS };
  return followTrunkWhileServing(app, { running, dataDir }, followed);
}

function lookWith(updates: SelfUpdates): Promise<void> {
  return updates.lookAtFollowedTrunk(new AbortController().signal);
}

async function leaveCopyReady(content = "new\n") {
  const tried = await bench.commitToTrunk(content);
  const { updates } = followTrunkOfBench();
  await lookWith(updates);
  return { tried, updates };
}

function keepVersionOfEarlierUpdate(): void {
  putFileAt(join(previous, "packages"), "left.txt", "older");
}

function expectRuntimeLeftAsItWas(before: Record<string, string>): void {
  expect(bench.filesOfRuntime()).toEqual(before);
  expect(existsSync(previous)).toBe(false);
}

describe("a copy that a look of this boros left ready", () => {
  it("is taken into the runtime, whose folder is kept as the previous version", async () => {
    const { tried, updates } = await leaveCopyReady();

    expect(await updates.takeReadyCopy()).toEqual({
      whyBorosEnds:
        `boros: took commit ${tried.slice(0, 10)} of the trunk main of the project shop into ${bench.runtime.folder}, ` +
        `and kept ${bench.running.slice(0, 10)}, which ran there, in ${previous}; ` +
        "ending so that the service starts boros again: a boros that was started by hand has to be started again by hand",
    });

    expect(commitOf(bench.runtime.folder)).toBe(tried);
    expect(readFileSync(join(bench.runtime.folder, "said.txt"), "utf8")).toBe("new\n");
    expect(commitOf(previous)).toBe(bench.running);
    expect(readFileSync(join(previous, "said.txt"), "utf8")).toBe("old\n");
    expect(existsSync(bench.copy)).toBe(false);
    expect(await bench.records()).toEqual([
      { kind: "runtimeMoved", left: bench.running, taken: tried, at: NOW },
    ]);
  });

  it("sets the previous version of an earlier update aside, for the next look to delete", async () => {
    keepVersionOfEarlierUpdate();
    const { updates } = await leaveCopyReady();

    expect(await updates.takeReadyCopy()).toBeDefined();

    expect(existsSync(join(previous, "packages"))).toBe(false);
    expect(commitOf(previous)).toBe(bench.running);
    expect(readFileSync(join(discarded, "packages", "left.txt"), "utf8")).toBe("older");

    await lookWith(followTrunkOfBench().updates);

    expect(existsSync(discarded)).toBe(false);
    expect(commitOf(previous)).toBe(bench.running);
  });

  it("is taken too when an earlier boros prepared it, once a look finds it", async () => {
    const tried = await bench.commitToTrunk("new\n");
    await bench.look();
    const { updates } = followTrunkOfBench();
    await lookWith(updates);

    expect(await updates.takeReadyCopy()).toBeDefined();

    expect(commitOf(bench.runtime.folder)).toBe(tried);
  });

  it("leaves the looks after it nothing to prepare", async () => {
    const { updates } = await leaveCopyReady();
    await updates.takeReadyCopy();
    const calls = bench.callsOfPrograms();
    const records = await bench.records();

    await lookWith(updates);

    expect(bench.callsOfPrograms()).toEqual(calls);
    expect(existsSync(bench.copy)).toBe(false);
    expect(await bench.records()).toEqual(records);
  });
});

describe("a copy that is not taken", () => {
  it("is one that no look of this boros found ready", async () => {
    await bench.commitToTrunk("new\n");
    await bench.look();
    const before = bench.filesOfRuntime();

    expect(await followTrunkOfBench().updates.takeReadyCopy()).toBeUndefined();

    expectRuntimeLeftAsItWas(before);
    expect(existsSync(bench.mark)).toBe(true);
  });

  it.each<[string, () => void]>([
    ["names another commit", () => writeFileSync(bench.mark, UNRELATED)],
    ["is gone", () => rmSync(bench.mark)],
  ])("is one whose mark %s since the look", async (_what, changeMark) => {
    const { updates } = await leaveCopyReady();
    const before = bench.filesOfRuntime();
    changeMark();

    expect(await updates.takeReadyCopy()).toBeUndefined();

    expectRuntimeLeftAsItWas(before);
    expect(await bench.records()).toEqual([]);
  });

  it("is one of a commit that a later look no longer finds on the trunk", async () => {
    const { updates } = await leaveCopyReady();
    const before = bench.filesOfRuntime();
    await gitOutput(bench.repository, ["update-ref", "refs/heads/main", bench.running]);
    await lookWith(updates);
    expect(existsSync(bench.copy)).toBe(false);

    expect(await updates.takeReadyCopy()).toBeUndefined();

    expectRuntimeLeftAsItWas(before);
  });

  it("is one that is still whole when a later look refuses the commit that took its place on the trunk", async () => {
    const { tried, updates } = await leaveCopyReady();
    const before = bench.filesOfRuntime();
    const rewritten = await gitOutput(bench.repository, [
      ...["-c", "user.name=ana", "-c", "user.email=ana@localhost"],
      ...["commit-tree", "-m", "rewritten", "main^{tree}"],
    ]);
    await gitOutput(bench.repository, ["update-ref", "refs/heads/main", rewritten]);
    await lookWith(updates);
    expect(await bench.records()).toMatchObject([{ kind: "updateRefused", tried: rewritten, stage: "take" }]);
    expect(readFileSync(bench.mark, "utf8")).toBe(tried);

    expect(await updates.takeReadyCopy()).toBeUndefined();

    expectRuntimeLeftAsItWas(before);
  });

  it("is one that is still whole when a later look cannot read the trunk", async () => {
    const { tried, updates } = await leaveCopyReady();
    const before = bench.filesOfRuntime();
    await gitOutput(bench.repository, ["update-ref", "-d", "refs/heads/main"]);
    await expect(lookWith(updates)).rejects.toThrow("rev-parse");
    expect(readFileSync(bench.mark, "utf8")).toBe(tried);

    expect(await updates.takeReadyCopy()).toBeUndefined();

    expectRuntimeLeftAsItWas(before);
  });
});

describe("the looks at a pace that are given whom to tell of a ready copy", () => {
  it("tell once a look leaves a copy ready", async () => {
    const tried = await bench.commitToTrunk("new\n");
    let told = 0;
    const looks = followTrunkOfBench().startLooks(() => {
      told += 1;
    });
    await waitOnTheClockUntil(() => told > 0);
    await looks.stop();

    expect(readFileSync(bench.mark, "utf8")).toBe(tried);
  });

  it("tell nothing after a look that leaves none", async () => {
    let told = 0;
    const looks = followTrunkOfBench().startLooks(() => {
      told += 1;
    });
    await waitOnTheClockUntil(() => bench.troubles.told.length > 0);
    await looks.stop();

    expect(told).toBe(0);
  });
});

describe("the idle moment of a boros that serves", () => {
  const restart = vi.fn(async () => undefined);
  const shelve = vi.fn(async () => "shelved");
  beforeEach(() => {
    restart.mockClear();
    shelve.mockClear();
  });

  it("is spent on the rest when no trunk is followed", async () => {
    expect(await takeReadyCopyOrElse(undefined, restart, shelve)).toBe("shelved");

    expect(restart).not.toHaveBeenCalled();
  });

  it("is spent on the rest when no copy is ready", async () => {
    await bench.commitToTrunk("new\n");
    const before = bench.filesOfRuntime();

    expect(await takeReadyCopyOrElse(followTrunkOfBench(), restart, shelve)).toBe("shelved");

    expect(restart).not.toHaveBeenCalled();
    expectRuntimeLeftAsItWas(before);
  });

  it("takes the ready copy and restarts boros, and does nothing else", async () => {
    const tried = await bench.commitToTrunk("new\n");
    const following = followTrunkOfBench();
    await lookWith(following.updates);

    expect(await takeReadyCopyOrElse(following, restart, shelve)).toBeUndefined();

    expect(commitOf(bench.runtime.folder)).toBe(tried);
    expect(restart.mock.calls).toEqual([
      [{ whyBorosEnds: expect.stringContaining(`took commit ${tried.slice(0, 10)} `) }],
    ]);
    expect(shelve).not.toHaveBeenCalled();
  });

  it("comes only once the work carries out no effect, and the copy is taken then", async () => {
    const tried = await bench.commitToTrunk("new\n");
    const following = followTrunkOfBench();
    await lookWith(following.updates);
    const app = testApplication({});
    const run = Promise.withResolvers<FakeEnding>();
    app.world.onRun = () => run.promise;
    const steps = [{ title: "Add the model", instructions: "Create the book model." }];
    const books = RequestSchema.parse({ stream: "books", intent: "Sell books in the shop.", steps });
    await submit(app, TEST_PROJECT, books);
    const doneWhenRestarted: string[][] = [];
    const rememberWorkDone = async () => {
      doneWhenRestarted.push([...app.world.log]);
      return undefined;
    };

    const working = workUntilTold(app, {
      before: () => {},
      wait: () => false,
      whenIdle: () => takeReadyCopyOrElse(following, rememberWorkDone, async () => undefined),
    });
    await waitOnTheClockUntil(() => app.world.log.includes("run books step 0 attempt 1"));
    expect(commitOf(bench.runtime.folder)).toBe(bench.running);
    run.resolve(DONE);
    await working;

    expect(doneWhenRestarted).toEqual([expect.arrayContaining(["merge books"])]);
    expect(commitOf(bench.runtime.folder)).toBe(tried);
  });
});
