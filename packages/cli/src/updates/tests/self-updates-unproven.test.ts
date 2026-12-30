import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { handClock } from "@boros/application/testing";
import { type CommitId, InstantSchema } from "@boros/kernel";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openUpdateBench, putFileAt, type UpdateBench } from "../../testing/update-bench.ts";
import { commitOf } from "../commit.ts";
import { SelfUpdates } from "../self-updates.ts";
import { findStandingOfVersion } from "../standing-of-version.ts";
import { keepUnprovenVersion, readUnprovenVersion } from "../unproven-version.ts";
import { readTrialOfUpdate } from "../update-trial.ts";

const DIED = "The process died.";

const life = vi.hoisted((): { diesAtRenameOf: string | undefined; isDead: boolean } => ({
  diesAtRenameOf: undefined,
  isDead: false,
}));
vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  const refuseTheDead = () => {
    if (life.isDead) throw new Error("The process died.");
  };
  return {
    ...fs,
    renameSync: (from: string, to: string) => {
      if (from === life.diesAtRenameOf) life.isDead = true;
      refuseTheDead();
      fs.renameSync(from, to);
    },
    rmSync: (path: string, options: object) => {
      refuseTheDead();
      fs.rmSync(path, options);
    },
  };
});

let bench: UpdateBench;
let previous: string;
beforeEach(async () => {
  bench = await openUpdateBench();
  previous = `${bench.runtime.folder}.previous`;
});
afterEach(() => {
  revive();
  bench.remove();
});

function revive(): void {
  life.diesAtRenameOf = undefined;
  life.isDead = false;
}

async function leaveCopyReady(): Promise<{ readonly tried: CommitId; readonly updates: SelfUpdates }> {
  const tried = await bench.commitToTrunk("new\n");
  const { store, troubles, policy, project, dataDir, runtime, running } = bench;
  const followed = { project, running, dataDir, doctorFlags: [], rehearsalFlags: [] };
  const updates = new SelfUpdates({ store, troubles, policy, clock: handClock() }, followed, runtime);
  await updates.lookAtFollowedTrunk(new AbortController().signal);
  return { tried, updates };
}

describe("the mark of a version that runs and did not prove itself", () => {
  const unproven = () => ({
    commit: bench.running,
    why: "No pass.",
    whyNotPutBack: "The previous version is missing.",
    since: InstantSchema.parse(5_000),
  });

  it("is cleared once another version took its place", async () => {
    const { tried, updates } = await leaveCopyReady();
    keepUnprovenVersion(bench.dataDir, unproven());

    const taken = await updates.takeReadyCopy();

    expect(taken?.whyBorosEnds.endsWith("has to be started again by hand")).toBe(true);
    expect(readUnprovenVersion(bench.dataDir)).toEqual({ kind: "none" });
    expect(findStandingOfVersion(tried, bench.dataDir)).toMatchObject({ kind: "onTrial" });
  });

  it("stays when a rename fails, since that version goes on running", async () => {
    putFileAt(join(previous, "packages"), "left.txt", "older");
    const { updates } = await leaveCopyReady();
    putFileAt(`${bench.runtime.folder}.discarded`, "left.txt", "oldest");
    keepUnprovenVersion(bench.dataDir, unproven());

    expect(await updates.takeReadyCopy()).toBeUndefined();

    expect(commitOf(bench.runtime.folder)).toBe(bench.running);
    expect(findStandingOfVersion(bench.running, bench.dataDir)).toEqual({
      kind: "unprovenAndStays",
      unproven: unproven(),
    });
  });

  it("stays when boros dies once the trial is opened, before the first rename", async () => {
    const { updates } = await leaveCopyReady();
    keepUnprovenVersion(bench.dataDir, unproven());
    life.diesAtRenameOf = bench.runtime.folder;

    await expect(updates.takeReadyCopy()).rejects.toThrow(DIED);
    revive();
    expect(readTrialOfUpdate(bench.dataDir).kind).toBe("open");

    expect(commitOf(bench.runtime.folder)).toBe(bench.running);
    expect(findStandingOfVersion(bench.running, bench.dataDir)).toMatchObject({ kind: "unprovenAndStays" });
  });

  it("does not stop the taking when it cannot be cleared, which is said as boros ends", async () => {
    const { tried, updates } = await leaveCopyReady();
    mkdirSync(join(bench.dataDir, "unproven-version.json"));

    const taken = await updates.takeReadyCopy();

    expect(taken?.whyBorosEnds).toContain(
      "has to be started again by hand; the mark of an earlier version that did not prove itself could not be cleared, and says nothing of this one: ",
    );
    expect(taken?.whyBorosEnds).toContain("EISDIR");
    expect(commitOf(bench.runtime.folder)).toBe(tried);
    expect(readTrialOfUpdate(bench.dataDir)).toMatchObject({ kind: "open", trial: { taken: tried } });
  });
});
