import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { InstantSchema } from "@boros/kernel";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openUpdateBench, putFileAt, type UpdateBench } from "../../testing/update-bench.ts";
import { commitOf } from "../commit.ts";
import { readTrialOfUpdate } from "../update-trial.ts";

const NOW = InstantSchema.parse(1_000);

const renames = vi.hoisted(() => ({ made: 0, failing: 0, why: "The folder is held." }));
vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  return {
    ...fs,
    renameSync: (from: string, to: string) => {
      if (to.endsWith("update-trial.json")) return fs.renameSync(from, to);
      renames.made += 1;
      if (renames.made === renames.failing) throw new Error(renames.why);
      fs.renameSync(from, to);
    },
  };
});

let bench: UpdateBench;
let previous: string;
let discarded: string;
beforeEach(async () => {
  bench = await openUpdateBench();
  previous = `${bench.runtime.folder}.previous`;
  discarded = `${bench.runtime.folder}.discarded`;
});
afterEach(() => bench.remove());

async function takeWithRenameThatFails(nth: number) {
  const tried = await bench.commitToTrunk("new\n");
  await bench.look();
  const updates = bench.updates();
  await updates.lookAtFollowedTrunk(new AbortController().signal);
  renames.made = 0;
  renames.failing = nth;
  return { tried, updates, taken: await updates.takeReadyCopy() };
}

describe("a taking whose rename fails", () => {
  it.each<[string, number]>([
    ["the runtime cannot be moved aside", 1],
    ["the copy cannot be moved into the place of the runtime", 2],
  ])("leaves the runtime as it was and is refused at take, when %s", async (_what, nth) => {
    const { running } = bench;
    const before = bench.filesOfRuntime();

    const { tried, taken } = await takeWithRenameThatFails(nth);

    expect(taken).toBeUndefined();
    expect(bench.filesOfRuntime()).toEqual(before);
    expect(existsSync(previous)).toBe(false);
    expect(commitOf(bench.runtime.folder)).toBe(running);
    expect(readTrialOfUpdate(bench.dataDir)).toEqual({ kind: "none" });
    expect(await bench.records()).toEqual([
      { kind: "runtimeMoved", left: running, taken: tried, at: NOW },
      { kind: "updateRefused", running, tried, stage: "take", said: renames.why, at: NOW },
    ]);
    const trouble =
      `This boros was not updated: commit ${tried.slice(0, 10)} could not be taken into a copy of the code, ` +
      `and ${running.slice(0, 10)} went on running. The last it said: ${renames.why}`;
    expect(bench.troubles.told.at(-1)).toEqual({
      about: "the commits that this boros refused to move to",
      wrong: [trouble],
    });
  });

  it.each<[string, number]>([
    ["that version cannot be set aside", 1],
    ["the runtime cannot be moved aside", 2],
    ["the copy cannot be moved into the place of the runtime", 3],
  ])("leaves the version that an earlier update kept where it was too, when %s", async (_what, nth) => {
    putFileAt(join(previous, "packages"), "left.txt", "older");
    const before = bench.filesOfRuntime();

    const { taken } = await takeWithRenameThatFails(nth);

    expect(taken).toBeUndefined();
    expect(bench.filesOfRuntime()).toEqual(before);
    expect(readFileSync(join(previous, "packages", "left.txt"), "utf8")).toBe("older");
    expect(existsSync(discarded)).toBe(false);
    expect(readTrialOfUpdate(bench.dataDir)).toEqual({ kind: "none" });
    expect(await bench.records()).toMatchObject([
      { kind: "runtimeMoved" },
      { stage: "take", said: renames.why },
    ]);
  });

  it("leaves the copy whole in that idle moment, and the next look deletes it", async () => {
    const { tried, updates } = await takeWithRenameThatFails(1);
    const called = bench.callsOfPrograms();
    const records = await bench.records();
    expect(readFileSync(bench.mark, "utf8")).toBe(tried);
    expect(readFileSync(join(bench.copy, "said.txt"), "utf8")).toBe("new\n");

    await updates.lookAtFollowedTrunk(new AbortController().signal);

    expect(existsSync(bench.copy)).toBe(false);
    expect(bench.callsOfPrograms()).toEqual(called);
    expect(await bench.records()).toEqual(records);
  });

  it("is not made again by an idle moment that comes before the next look", async () => {
    const { updates } = await takeWithRenameThatFails(1);
    const records = await bench.records();
    renames.made = 0;

    expect(await updates.takeReadyCopy()).toBeUndefined();

    expect(renames.made).toBe(0);
    expect(await bench.records()).toEqual(records);
    expect(commitOf(bench.runtime.folder)).toBe(bench.running);
  });
});
