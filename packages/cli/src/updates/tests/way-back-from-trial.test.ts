import { mkdirSync, renameSync } from "node:fs";
import { handClock } from "@boros/application/testing";
import { InstantSchema } from "@boros/kernel";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openTrialBench, type TrialBench, writeStandInVersion } from "../../testing/trial-bench.ts";
import type { EndOfGoingBack } from "../put-back.ts";
import { RUNTIME_OF_THIS_BOROS } from "../self-updates.ts";
import { goBackFromTrial, type InstallationOnTrial } from "../way-back-from-trial.ts";

const WHY = "It did not prove itself in 15 minutes.\nNo pass of its work ended well.";

let bench: TrialBench;
beforeEach(async () => {
  bench = await openTrialBench();
});
afterEach(() => {
  vi.restoreAllMocks();
  bench.remove();
});

function goBack(change: Partial<InstallationOnTrial> = {}): Promise<EndOfGoingBack> {
  const runtime = { ...RUNTIME_OF_THIS_BOROS, folder: bench.folder };
  const usual = { clock: handClock(), given: bench.given, runtime, openStore: bench.openStore };
  return goBackFromTrial({ ...usual, ...change }, bench, WHY, async () => {});
}

describe("the way back from a version that did not prove itself", () => {
  it("puts the previous version back, records what was wrong, and closes the store", async () => {
    const store = bench.openStore();
    const close = vi.spyOn(store, "close");

    expect(await goBack({ openStore: () => store })).toEqual({ kind: "wentBack" });

    expect(close).toHaveBeenCalledTimes(1);
    expect(bench.commits()).toEqual({ runtime: bench.left, previous: undefined, discarded: bench.taken });
    expect((await bench.records()).at(-1)).toEqual({
      kind: "updateRefused",
      running: bench.left,
      tried: bench.taken,
      stage: "trial",
      said: WHY,
      at: InstantSchema.parse(1_000),
    });
  });

  it("answers that nothing moved, and why, when the store cannot be read as the new version left it", async () => {
    const why = "The database is at version 99, and this boros knows version 1.";
    const before = bench.commits();

    const end = await goBack({
      openStore: () => {
        throw new Error(why);
      },
    });

    expect(end).toEqual({ kind: "nothingMoved", why });
    expect(bench.commits()).toEqual(before);
  });

  it("closes the store when nothing can move too", async () => {
    renameSync(bench.previous, `${bench.previous}.away`);
    const store = bench.openStore();
    const close = vi.spyOn(store, "close");

    expect(await goBack({ openStore: () => store })).toMatchObject({ kind: "nothingMoved" });

    expect(close).toHaveBeenCalledTimes(1);
  });
});

describe("a way back that was cut between its two renames", () => {
  it("starts again from the version given up, which takes its folder first", async () => {
    renameSync(bench.folder, bench.discarded);

    expect(await goBack()).toEqual({ kind: "wentBack" });

    expect(bench.commits()).toEqual({ runtime: bench.left, previous: undefined, discarded: bench.taken });
  });

  it("leaves the version given up in its folder when nothing can go back any more", async () => {
    renameSync(bench.folder, bench.discarded);
    renameSync(bench.previous, `${bench.previous}.away`);

    expect(await goBack()).toMatchObject({ kind: "nothingMoved" });

    expect(bench.commits()).toEqual({ runtime: bench.taken, previous: undefined, discarded: undefined });
  });

  it("does not put a version of another commit in the folder of boros", async () => {
    renameSync(bench.folder, `${bench.folder}.away`);
    const older = writeStandInVersion(bench.discarded, { serve: "" });

    expect(await goBack()).toMatchObject({ kind: "nothingMoved" });

    expect(bench.commits()).toEqual({ runtime: undefined, previous: bench.left, discarded: older });
  });

  it("does not touch a folder of boros that is there", async () => {
    renameSync(bench.folder, bench.discarded);
    mkdirSync(bench.folder);

    expect(await goBack()).toMatchObject({ kind: "nothingMoved" });

    expect(bench.commits()).toMatchObject({ previous: bench.left, discarded: bench.taken });
  });
});
