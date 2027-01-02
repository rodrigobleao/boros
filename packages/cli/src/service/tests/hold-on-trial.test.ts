import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { Closing, type WorkStore } from "@boros/application";
import { listTroubles, TEST_POLICY } from "@boros/application/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type HeldBench, ON_TRIAL, openHeldBench } from "../../testing/held-bench.ts";
import { workOnceTrialCloses } from "../hold-on-trial.ts";

const HOLDER = { pid: 4242, startedAt: "Tue Dec 29 05:42:53 2026" };
const FILE_OF_HOLDER = '{"pid":4242,"startedAt":"Tue Dec 29 05:42:53 2026"}';

let bench: HeldBench;
beforeEach(() => {
  bench = openHeldBench();
  bench.openTrial();
});
afterEach(() => {
  vi.restoreAllMocks();
  bench.remove();
});

function holdVersion() {
  const opened = bench.openVersionOnTrial();
  const { troubles } = opened;
  const state = { isStoreBroken: false, readings: 0 };
  const store: WorkStore = {
    close: () => {},
    transaction: (work) => {
      state.readings += 1;
      if (state.isStoreBroken) return Promise.reject(new Error("The store is busy."));
      return opened.store.transaction(work);
    },
  };
  const closing = new Closing();
  const lines: string[] = [];
  const codes: number[] = [];
  const startWork = vi.fn(async () => {});
  const waits: number[] = [];
  const work = (steps: readonly (() => boolean)[]) => {
    const waitForNextLook = async (ms: number) => {
      waits.push(ms);
      return steps[waits.length - 1]?.() ?? false;
    };
    const ending = { say: (line: string) => lines.push(line), end: (code: number) => codes.push(code) };
    const version = {
      app: { policy: TEST_POLICY, store, troubles },
      closing,
      running: ON_TRIAL,
      dataDir: bench.dataDir,
      holder: HOLDER,
      ending,
      waitForNextLook,
    };
    return workOnceTrialCloses(version, startWork);
  };
  return { state, troubles, closing, lines, codes, startWork, waits, work };
}

const lookAgain = () => true;
const closeTrialAndLookAgain = () => {
  bench.closeTrial();
  return true;
};

describe("a version that is held by its trial", () => {
  it("looks every second, reads the work once, and works once the trial is closed", async () => {
    const held = holdVersion();
    const foundAtFirstWait: (string | undefined)[] = [];

    await held.work([
      () => foundAtFirstWait.push(bench.firstPass()) > 0,
      lookAgain,
      () => {
        expect(held.startWork).not.toHaveBeenCalled();
        return closeTrialAndLookAgain();
      },
    ]);

    expect(foundAtFirstWait).toEqual([FILE_OF_HOLDER]);
    expect(held.waits).toEqual([1_000, 1_000, 1_000]);
    expect(held.state.readings).toBe(1);
    expect(held.startWork).toHaveBeenCalledOnce();
    expect(held.lines).toHaveLength(2);
    expect(listTroubles(held.troubles)).toEqual([]);
    expect(held.codes).toEqual([]);
  });

  it("does not prove itself while the work cannot be read, says why, and does once it can", async () => {
    const held = holdVersion();
    held.state.isStoreBroken = true;
    const found: (string | undefined)[] = [];
    const lookWithStore = (isStoreBroken: boolean) => () => {
      found.push(bench.firstPass());
      held.state.isStoreBroken = isStoreBroken;
      return true;
    };

    await held.work([lookWithStore(true), lookWithStore(false), lookWithStore(false), () => false]);

    expect(found).toEqual([undefined, undefined, FILE_OF_HOLDER]);
    const about = "the work that a version on trial reads";
    const wrong = [
      "This version is on trial and could not read the work that waits, so it has not proved itself, and it reads it again: The store is busy.",
    ];
    expect(held.troubles.told.filter((told) => told.about === about)).toEqual([
      { about, wrong },
      { about, wrong },
      { about, wrong: [] },
    ]);
    expect(held.troubles.kindOfEachSubject.get(about)).toBe("lasting");
  });

  it("stays held by a verdict to give it up, and does not work when it is told to end", async () => {
    const held = holdVersion();

    await held.work([
      () => {
        bench.openTrial({ givenUp: { why: "It did not prove itself." } });
        return true;
      },
      lookAgain,
      () => false,
    ]);

    expect(held.waits).toHaveLength(3);
    expect(held.startWork).not.toHaveBeenCalled();
    expect(held.lines).toHaveLength(1);
  });

  it("does not take a trial that cannot be read for one that is closed, and says why", async () => {
    const held = holdVersion();

    await held.work([
      () => {
        bench.closeTrial();
        mkdirSync(join(bench.dataDir, "update-trial.json"));
        return true;
      },
      () => false,
    ]);

    expect(held.startWork).not.toHaveBeenCalled();
    const about = "the trial of this version";
    expect(held.troubles.told.filter((told) => told.about === about)).toEqual([
      { about, wrong: [] },
      {
        about,
        wrong: [
          expect.stringMatching(
            /^This version goes on taking no order and starting no work\. Whether this version is on trial cannot be read in the data folder .*: EISDIR/,
          ),
        ],
      },
    ]);
    expect(held.troubles.kindOfEachSubject.get(about)).toBe("lasting");
  });

  it("does not say that it proved itself when it was told to close as it read the work", async () => {
    const held = holdVersion();
    held.closing.beginClosing();

    await held.work([() => false]);

    expect(held.state.readings).toBe(1);
    expect(bench.firstPass()).toBeUndefined();
  });
});

describe("the work that begins once a trial is closed", () => {
  it("fails as it does without a trial when boros is closing by then", async () => {
    const held = holdVersion();
    bench.closeTrial();
    held.startWork.mockImplementation(async () => {
      held.closing.beginClosing();
      throw new Error("The work broke.");
    });

    await expect(held.work([])).rejects.toThrow("The work broke.");

    expect(held.codes).toEqual([]);
    expect(held.lines).toHaveLength(2);
  });
});
